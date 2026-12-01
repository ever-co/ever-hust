/**
 * POST /api/organizations/[orgId]/members: inviting a member stored the invitation and answered
 * 201, but no email was sent and the accept link was not returned, so the invitee had no way to
 * join. The route now emails the accept link (/organizations/invitations/<token>) and returns
 * `emailSent` and `inviteUrl`, so the page can show the link when the email did not go out.
 *
 * An invitation the invitee never opened stayed `pending` after its 7 days, and the route refused
 * every later invite to that address ("An invitation is already pending"), so the person could
 * never be added. The POST now marks such an invitation expired and creates a new one, and the
 * GET lists only pending invitations that have not expired.
 *
 * The db below answers the route's query shapes with rows per table, filtered by the where
 * clause and projected through the columns the route selects. `@ever-hust/email` is mocked: no
 * email is sent.
 */
type Row = Record<string, unknown>;
type Column = { table: string; column: string };
/** A where clause, built by the drizzle-orm mock below as a row predicate. */
type Cond = (row: Row) => boolean;

function mockTable(name: string, columns: string[]) {
  const t: Record<string, unknown> = { _name: name };
  for (const column of columns) t[column] = { table: name, column };
  return t as { _name: string } & Record<string, Column>;
}

const mockOrganizations = mockTable("organizations", ["id", "name", "maxMembers"]);
const mockMembers = mockTable("organizationMembers", [
  "id",
  "organizationId",
  "userId",
  "role",
  "joinedAt",
]);
const mockInvitations = mockTable("organizationInvitations", [
  "id",
  "organizationId",
  "email",
  "role",
  "status",
  "token",
  "invitedById",
  "expiresAt",
  "createdAt",
]);
const mockUsers = mockTable("users", ["id", "name", "email", "image"]);

jest.mock("@ever-hust/db/schema", () => ({
  organizations: mockOrganizations,
  organizationMembers: mockMembers,
  organizationInvitations: mockInvitations,
  users: mockUsers,
}));
jest.mock("drizzle-orm", () => ({
  eq: (col: Column, val: unknown): Cond => (row) => row[col.column] === val,
  gt: (col: Column, val: Date): Cond => (row) => (row[col.column] as Date) > val,
  lte: (col: Column, val: Date): Cond => (row) => (row[col.column] as Date) <= val,
  and: (...conds: Cond[]): Cond => (row) => conds.every((cond) => cond(row)),
  desc: (col: Column) => ({ desc: col }),
  count: jest.fn(() => ({ aggregate: "count" })),
  // The route writes sql only as sql`lower(${column}) = ${value}`.
  sql: (_strings: TemplateStringsArray, col: Column, val: unknown): Cond => (row) =>
    String(row[col.column]).toLowerCase() === val,
}));

/** Rows per table; `.where()` filters them and `.limit()` projects them through the selected columns. */
const mockRows = new Map<string, Row[]>();
/** Rows an awaited `.where()` (the member count) answers with, per table. */
const mockCountRows = new Map<string, Row[]>();
const mockInserted: Row[] = [];
/** Every `update().set().where()` the route ran. */
const mockUpdates: Array<{ table: string; values: Row }> = [];

function mockProject(projection: Record<string, unknown>, rows: Row[]): Row[] {
  return rows.map((row) => {
    const out: Row = {};
    for (const [key, col] of Object.entries(projection)) {
      if (col && typeof col === "object" && "column" in col) {
        out[key] = row[(col as Column).column];
      }
    }
    return out;
  });
}

function mockWhere(projection: Record<string, unknown>, table: { _name: string }) {
  return (cond?: Cond) => {
    const matching = (mockRows.get(table._name) ?? []).filter((row) => !cond || cond(row));
    return {
      limit: async (n: number) => mockProject(projection, matching.slice(0, n)),
      orderBy: (order: { desc: Column }) => ({
        limit: async (n: number) => {
          const key = order.desc.column;
          const sorted = [...matching].sort((a, b) => +(b[key] as Date) - +(a[key] as Date));
          return mockProject(projection, sorted.slice(0, n));
        },
      }),
      then: (resolve: (v: Row[]) => unknown, reject: (e: unknown) => unknown) =>
        Promise.resolve(mockCountRows.get(table._name) ?? []).then(resolve, reject),
    };
  };
}

jest.mock("@ever-hust/db", () => ({
  db: {
    select: (projection: Record<string, unknown>) => ({
      from: (table: { _name: string }) => ({
        where: mockWhere(projection, table),
        // The members list joins users; its rows are seeded on organizationMembers.
        innerJoin: () => ({ where: mockWhere(projection, table) }),
      }),
    }),
    update: (table: { _name: string }) => ({
      set: (values: Row) => ({
        where: async (cond: Cond) => {
          mockUpdates.push({ table: table._name, values });
          for (const row of mockRows.get(table._name) ?? []) {
            if (cond(row)) Object.assign(row, values);
          }
        },
      }),
    }),
    insert: () => ({
      values: (values: Row) => ({
        returning: async () => {
          const row = { id: 55, status: "pending", createdAt: new Date(), ...values };
          mockInserted.push(row);
          return [row];
        },
      }),
    }),
  },
}));

let mockInviter: { id: string; name: string; email: string; emailVerified: boolean };
jest.mock("../auth-org", () => ({
  requireOrgRole: async () => ({ user: mockInviter, orgRole: "owner" }),
  requireOrgMember: async () => ({ user: mockInviter, orgRole: "owner" }),
}));
jest.mock("../rate-limit", () => ({ applyRateLimit: () => null }));

const mockSendInvitation = jest.fn();
jest.mock("@ever-hust/email", () => ({
  sendOrganizationInvitationEmail: (...args: unknown[]) => mockSendInvitation(...args),
  getAppUrl: () => "https://app.hust.test",
  isDeduplicatedEmail: (r: unknown) =>
    (r as { deduplicated?: unknown } | null)?.deduplicated === true,
}));

import { GET, POST } from "../../app/api/organizations/[orgId]/members/route";

const context = { params: Promise.resolve({ orgId: "42" }) };
const inviteRequest = (body: unknown = { email: "Invitee@Example.com", role: "member" }) =>
  new Request("http://localhost/api/organizations/42/members", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const DAY_MS = 24 * 60 * 60 * 1000;
const yesterday = () => new Date(Date.now() - DAY_MS);
const inSixDays = () => new Date(Date.now() + 6 * DAY_MS);

/** An invitation row as the table stores it. */
function invitationRow(overrides: Row): Row {
  return {
    id: 9,
    organizationId: 42,
    email: "invitee@example.com",
    role: "member",
    status: "pending",
    token: "old-token",
    invitedById: "user-owner",
    expiresAt: inSixDays(),
    createdAt: new Date(Date.now() - DAY_MS),
    ...overrides,
  };
}

function storedToken(): string {
  expect(mockInserted).toHaveLength(1);
  const token = mockInserted[0]!.token;
  expect(typeof token).toBe("string");
  return token as string;
}

describe("POST /api/organizations/[orgId]/members sends the invitation", () => {
  let errorSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    mockRows.clear();
    mockCountRows.clear();
    mockInserted.length = 0;
    mockUpdates.length = 0;
    mockRows.set("organizations", [{ id: 42, name: "Acme & <Co>", maxMembers: 10 }]);
    mockRows.set("users", []);
    mockRows.set("organizationMembers", []);
    mockRows.set("organizationInvitations", []);
    mockCountRows.set("organizationMembers", [{ value: 1 }]);
    mockInviter = {
      id: "user-owner",
      name: "  Olivia Owner  ",
      email: "olivia@acme.test",
      emailVerified: true,
    };
    mockSendInvitation.mockResolvedValue({ id: "email_1" });
    errorSpy = jest.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    errorSpy.mockRestore();
  });

  it("emails the invitee once, with an accept URL that carries the stored token", async () => {
    const res = await POST(inviteRequest(), context);
    expect(res.status).toBe(201);

    const token = storedToken();
    expect(mockSendInvitation).toHaveBeenCalledTimes(1);
    expect(mockSendInvitation).toHaveBeenCalledWith({
      to: "invitee@example.com",
      orgName: "Acme & <Co>",
      inviterName: "Olivia Owner",
      role: "member",
      acceptUrl: `https://app.hust.test/organizations/invitations/${token}`,
      invitationId: 55,
      invitedAt: mockInserted[0]!.createdAt,
    });
  });

  it("returns emailSent and the invite URL with the invitation", async () => {
    const res = await POST(inviteRequest(), context);
    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      invitation: { id: number };
      emailSent: boolean;
      inviteUrl: string;
    };

    const token = storedToken();
    expect(body.invitation.id).toBe(55);
    expect(body.emailSent).toBe(true);
    expect(body.inviteUrl).toBe(`https://app.hust.test/organizations/invitations/${token}`);
  });

  it("still answers 201 with emailSent false and the invite URL when the send throws", async () => {
    mockSendInvitation.mockRejectedValueOnce(new Error("RESEND_API_KEY environment variable is not configured"));

    const res = await POST(inviteRequest(), context);
    expect(res.status).toBe(201);
    const body = (await res.json()) as { emailSent: boolean; inviteUrl: string };

    const token = storedToken();
    expect(body.emailSent).toBe(false);
    expect(body.inviteUrl).toBe(`https://app.hust.test/organizations/invitations/${token}`);
    expect(mockSendInvitation).toHaveBeenCalledTimes(1);

    // The failure is logged, and the log never carries the token.
    expect(errorSpy).toHaveBeenCalled();
    for (const call of errorSpy.mock.calls) {
      expect(JSON.stringify(call.map((a: unknown) => (a instanceof Error ? a.message : a)))).not.toContain(token);
    }
  });

  it("keeps the token out of the log even when the send error echoes the accept URL", async () => {
    mockSendInvitation.mockImplementationOnce(async ({ acceptUrl }: { acceptUrl: string }) => {
      throw new Error(`Failed to send organization invitation email: bad link ${acceptUrl}`);
    });

    const res = await POST(inviteRequest(), context);
    expect(res.status).toBe(201);
    expect(((await res.json()) as { emailSent: boolean }).emailSent).toBe(false);

    const token = storedToken();
    expect(errorSpy).toHaveBeenCalled();
    for (const call of errorSpy.mock.calls) {
      expect(JSON.stringify(call.map((a: unknown) => (a instanceof Error ? a.message : a)))).not.toContain(token);
    }
  });

  it("reports emailSent false when Resend says the same send is still in flight", async () => {
    mockSendInvitation.mockResolvedValueOnce({ id: null, deduplicated: true, reason: "in_flight" });

    const res = await POST(inviteRequest(), context);
    expect(res.status).toBe(201);
    const body = (await res.json()) as { emailSent: boolean; inviteUrl: string };
    expect(body.emailSent).toBe(false);
    expect(body.inviteUrl).toContain(`/organizations/invitations/${storedToken()}`);
  });

  it("does not email from an unverified inviter (a guest), but still returns the invite URL", async () => {
    mockInviter = {
      id: "guest-1",
      name: "Your account is locked, restore it at evil.example",
      email: "guest-1@hust.local",
      emailVerified: false,
    };

    const res = await POST(inviteRequest(), context);
    expect(res.status).toBe(201);
    const body = (await res.json()) as { emailSent: boolean; inviteUrl: string };

    expect(mockSendInvitation).not.toHaveBeenCalled();
    expect(body.emailSent).toBe(false);
    expect(body.inviteUrl).toBe(`https://app.hust.test/organizations/invitations/${storedToken()}`);
  });

  it("falls back to the inviter's email local part when the name is blank", async () => {
    mockInviter = { ...mockInviter, name: "   " };

    const res = await POST(inviteRequest(), context);
    expect(res.status).toBe(201);
    expect(mockSendInvitation).toHaveBeenCalledWith(
      expect.objectContaining({ inviterName: "olivia" }),
    );
  });

  it("sends nothing when the invitation is refused (already pending)", async () => {
    mockRows.set("organizationInvitations", [invitationRow({ id: 9, expiresAt: inSixDays() })]);

    const res = await POST(inviteRequest(), context);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe(
      "An invitation is already pending for this email",
    );
    expect(mockInserted).toHaveLength(0);
    expect(mockUpdates).toHaveLength(0);
    expect(mockSendInvitation).not.toHaveBeenCalled();
  });

  it("re-invites an email whose pending invitation expired unopened, and marks the old one expired", async () => {
    const stale = invitationRow({ id: 9, expiresAt: yesterday() });
    // Another address's expired invitation is not this invite's business.
    const otherStale = invitationRow({ id: 10, email: "someone@example.com", expiresAt: yesterday() });
    mockRows.set("organizationInvitations", [stale, otherStale]);

    const res = await POST(inviteRequest(), context);
    expect(res.status).toBe(201);

    const token = storedToken();
    expect(token).not.toBe("old-token");
    expect(mockInserted[0]).toMatchObject({ email: "invitee@example.com", role: "member" });
    expect((mockInserted[0]!.expiresAt as Date).getTime()).toBeGreaterThan(Date.now());
    expect(stale.status).toBe("expired");
    expect(otherStale.status).toBe("pending");
    expect(mockSendInvitation).toHaveBeenCalledTimes(1);
  });

  it("still refuses when a valid pending invitation sits next to an expired one for the email", async () => {
    const stale = invitationRow({ id: 9, expiresAt: yesterday() });
    const valid = invitationRow({ id: 11, token: "newer-token", expiresAt: inSixDays() });
    mockRows.set("organizationInvitations", [stale, valid]);

    const res = await POST(inviteRequest(), context);
    expect(res.status).toBe(400);
    expect(mockInserted).toHaveLength(0);
    expect(valid.status).toBe("pending");
    expect(mockSendInvitation).not.toHaveBeenCalled();
  });
});

describe("GET /api/organizations/[orgId]/members lists pending invitations", () => {
  beforeEach(() => {
    mockRows.clear();
    mockCountRows.clear();
    mockRows.set("organizationMembers", []);
    mockInviter = {
      id: "user-owner",
      name: "Olivia Owner",
      email: "olivia@acme.test",
      emailVerified: true,
    };
  });

  it("leaves out an invitation whose expiry has passed", async () => {
    mockRows.set("organizationInvitations", [
      invitationRow({ id: 1, email: "fresh@example.com", expiresAt: inSixDays() }),
      invitationRow({ id: 2, email: "stale@example.com", expiresAt: yesterday() }),
      invitationRow({ id: 3, email: "joined@example.com", status: "accepted" }),
      invitationRow({ id: 4, organizationId: 7, email: "elsewhere@example.com" }),
    ]);

    const res = await GET(new Request("http://localhost/api/organizations/42/members"), context);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { invitations: Array<{ id: number; email: string }> };
    expect(body.invitations.map((inv) => inv.email)).toEqual(["fresh@example.com"]);
  });
});

/**
 * `?page=` on the public job search and the admin user and job lists. Each route turns it into
 * the query's OFFSET as `(page - 1) * limit`, and Postgres takes OFFSET only in the bigint range.
 * The schemas had no upper bound on `page`, and `1e19` counts as an integer, so
 * `?page=10000000000000000000` passed, the offset came out near 2.5e20, Postgres refused it and the
 * route answered 500 ("Database query failed" on the search) instead of 400.
 *
 * Every database call below throws unless a test lets the query run, so a test that expects 400
 * also proves the route stopped before it touched the database.
 */

/** Set by a test that lets the query run; while null, every database call throws. */
let mockQueryLog: { limit: unknown[]; offset: unknown[] } | null = null;

const mockDbCall = jest.fn((op: string): unknown => {
  if (!mockQueryLog) throw new Error(`db.${op} must not be reached`);
  return recordingQuery(mockQueryLog);
});

jest.mock("@ever-hust/db", () => ({
  db: {
    select: () => mockDbCall("select"),
    update: () => mockDbCall("update"),
    delete: () => mockDbCall("delete"),
    insert: () => mockDbCall("insert"),
    transaction: () => mockDbCall("transaction"),
  },
  escapeIlike: (s: string) => s,
  jobs: {},
}));
jest.mock("@ever-hust/db/schema", () => ({ users: {}, jobs: {} }));
jest.mock("drizzle-orm", () => ({
  and: () => ({}),
  count: () => ({}),
  desc: () => ({}),
  ilike: () => ({}),
  or: () => ({}),
  sql: () => ({}),
}));
jest.mock("../job-search-filters", () => ({
  buildJobFilterConditions: () => [],
  hiddenJobsExclusion: () => ({}),
  newestFirst: () => ({}),
}));
// The search is public: an anonymous visitor reaches the query.
jest.mock("../get-session-user", () => ({
  getSessionUser: async () => null,
}));
// The real requireRole reads the role from the database; these tests are about what follows it.
jest.mock("../auth-roles", () => ({
  requireRole: async () => ({ id: "admin-1", email: "admin@example.com", role: "admin" }),
}));
jest.mock("../rate-limit", () => ({ applyRateLimit: () => null }));

import { GET as searchJobs } from "../../app/api/jobs/search/route";
import { GET as getAdminUsers } from "../../app/api/admin/users/route";
import { GET as getAdminJobs } from "../../app/api/admin/jobs/route";

/** A query builder that records `.limit()` / `.offset()` and resolves to no rows. */
function recordingQuery(log: { limit: unknown[]; offset: unknown[] }) {
  const query = {
    from: () => query,
    where: () => query,
    orderBy: () => query,
    limit: (n: unknown) => {
      log.limit.push(n);
      return query;
    },
    offset: (n: unknown) => {
      log.offset.push(n);
      return query;
    },
    then: (resolve: (rows: unknown[]) => unknown) => resolve([]),
  };
  return query;
}

const get = (path: string) => new Request(`http://localhost${path}`);

async function errorOf(res: Response): Promise<string> {
  return ((await res.json()) as { error: string }).error;
}

beforeEach(() => {
  mockQueryLog = null;
  mockDbCall.mockClear();
});

/** Lets the query run and returns what reached `.limit()` and `.offset()`. */
function runQueries() {
  mockQueryLog = { limit: [], offset: [] };
  return mockQueryLog;
}

const INT4_MAX = 2147483647;

// Not a whole number from 1 to INT4_MAX. `1e19` and its long form are integers to Zod.
const BAD_PAGES = [
  "1e19",
  "10000000000000000000",
  "2147483648",
  "1.5",
  "0",
  "-1",
  "Infinity",
  "abc",
];

describe("GET /api/jobs/search", () => {
  it("returns 400 for ?page=10000000000000000000 without calling the database", async () => {
    const res = await searchJobs(get("/api/jobs/search?page=10000000000000000000"));
    expect(res.status).toBe(400);
    expect(await errorOf(res)).toBe("Invalid search parameters");
    expect(mockDbCall).not.toHaveBeenCalled();
  });

  it.each(BAD_PAGES)("returns 400 for ?page=%s without calling the database", async (page) => {
    const res = await searchJobs(get(`/api/jobs/search?page=${page}`));
    expect(res.status).toBe(400);
    expect(mockDbCall).not.toHaveBeenCalled();
  });

  it("queries the database for ?page=2147483647", async () => {
    const log = runQueries();
    const res = await searchJobs(get(`/api/jobs/search?page=${INT4_MAX}`));
    expect(res.status).toBe(200);
    expect(log).toEqual({ limit: [25], offset: [(INT4_MAX - 1) * 25] });
    expect(await res.json()).toMatchObject({ page: INT4_MAX, limit: 25, hasMore: false });
  });

  it("keeps page 1 when it is missing", async () => {
    const log = runQueries();
    const res = await searchJobs(get("/api/jobs/search?limit=5"));
    expect(res.status).toBe(200);
    expect(log).toEqual({ limit: [5], offset: [0] });
  });
});

describe.each([
  ["/api/admin/users", getAdminUsers],
  ["/api/admin/jobs", getAdminJobs],
] as const)("GET %s", (path, getList) => {
  it("returns 400 for ?page=10000000000000000000 without calling the database", async () => {
    const res = await getList(get(`${path}?page=10000000000000000000`));
    expect(res.status).toBe(400);
    expect(await errorOf(res)).toMatch(/^page: /);
    expect(mockDbCall).not.toHaveBeenCalled();
  });

  it.each(BAD_PAGES)("returns 400 for ?page=%s without calling the database", async (page) => {
    const res = await getList(get(`${path}?page=${page}`));
    expect(res.status).toBe(400);
    expect(mockDbCall).not.toHaveBeenCalled();
  });

  it("queries the database for ?page=2147483647 at the largest limit", async () => {
    const log = runQueries();
    const res = await getList(get(`${path}?page=${INT4_MAX}&limit=100`));
    expect(res.status).toBe(200);
    // INT4_MAX pages of 100 rows is still far inside the bigint range Postgres takes for OFFSET.
    expect(log).toEqual({ limit: [100], offset: [(INT4_MAX - 1) * 100] });
    expect(await res.json()).toMatchObject({ pagination: { page: INT4_MAX, limit: 100 } });
  });

  it("keeps page 1 when it is missing", async () => {
    const log = runQueries();
    const res = await getList(get(path));
    expect(res.status).toBe(200);
    expect(log).toEqual({ limit: [20], offset: [0] });
  });
});

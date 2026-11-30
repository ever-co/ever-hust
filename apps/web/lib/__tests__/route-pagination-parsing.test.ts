/**
 * `limit` and `offset` on the signed-in user's list routes. They reach Postgres as LIMIT and
 * OFFSET, which take whole numbers in the bigint range. recommended-jobs and funnel/history read
 * them with `Number(raw) || fallback` and clamped the result, so `1.5` or `1e19` went through, and
 * the applications schema had no upper bound on `offset`, where `1e19` counts as an integer.
 * Postgres refused the value and the route answered 500 with a "Failed query" log line.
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
  jobs: {},
  evaluations: {},
  applications: {},
  funnelSnapshots: {},
}));
jest.mock("drizzle-orm", () => ({
  eq: () => ({}),
  and: () => ({}),
  desc: () => ({}),
  sql: () => ({}),
}));
jest.mock("@ever-hust/ai/cadence/follow-ups", () => ({
  followUpUrgency: () => ({ urgency: "none", label: "", daysSinceActivity: 0 }),
}));
jest.mock("../get-session-user", () => ({
  requireSessionUser: async () => ({ id: "user-1", email: "user@example.com" }),
}));
jest.mock("../rate-limit", () => ({ applyRateLimit: () => null }));

import { GET as getRecommendedJobs } from "../../app/api/user/recommended-jobs/route";
import { GET as getFunnelHistory } from "../../app/api/user/funnel/history/route";
import { GET as getApplications } from "../../app/api/user/applications/route";

/** A query builder that records `.limit()` / `.offset()` and resolves to no rows. */
function recordingQuery(log: { limit: unknown[]; offset: unknown[] }) {
  const query = {
    from: () => query,
    leftJoin: () => query,
    innerJoin: () => query,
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

// Not whole numbers, or past what Postgres takes for LIMIT / OFFSET (bigint tops out at ~9.2e18).
const NOT_AN_INTEGER = ["1.5", "1e19", "10000000000000000000", "Infinity", "abc"];
const BAD_OFFSETS = [...NOT_AN_INTEGER, "2147483648", "-1"];

describe("GET /api/user/recommended-jobs", () => {
  const BAD_LIMITS = [...NOT_AN_INTEGER, "0", "-1", "101"];

  it("returns 400 for ?offset=1.5 without calling the database", async () => {
    const res = await getRecommendedJobs(get("/api/user/recommended-jobs?offset=1.5"));
    expect(res.status).toBe(400);
    expect(await errorOf(res)).toBe("Invalid query parameters");
    expect(mockDbCall).not.toHaveBeenCalled();
  });

  it.each(BAD_LIMITS)("returns 400 for ?limit=%s without calling the database", async (limit) => {
    const res = await getRecommendedJobs(get(`/api/user/recommended-jobs?limit=${limit}`));
    expect(res.status).toBe(400);
    expect(mockDbCall).not.toHaveBeenCalled();
  });

  it.each(BAD_OFFSETS)(
    "returns 400 for ?offset=%s without calling the database",
    async (offset) => {
      const res = await getRecommendedJobs(get(`/api/user/recommended-jobs?offset=${offset}`));
      expect(res.status).toBe(400);
      expect(mockDbCall).not.toHaveBeenCalled();
    },
  );

  it("queries the database for the largest limit and offset", async () => {
    const res = await getRecommendedJobs(
      get("/api/user/recommended-jobs?limit=100&offset=2147483647"),
    );
    // The stub database throws on any call, which the route turns into its 500.
    expect(res.status).toBe(500);
    expect(mockDbCall).toHaveBeenCalledWith("select");
  });

  it("keeps limit 25 and offset 0 when both are missing", async () => {
    const log = runQueries();
    const res = await getRecommendedJobs(get("/api/user/recommended-jobs"));
    expect(res.status).toBe(200);
    expect(log).toEqual({ limit: [25], offset: [0] });
    expect(await res.json()).toMatchObject({ limit: 25, offset: 0 });
  });

  it("passes the page the jobs canvas asks for to the query", async () => {
    const log = runQueries();
    const res = await getRecommendedJobs(get("/api/user/recommended-jobs?limit=25&offset=50"));
    expect(res.status).toBe(200);
    expect(log).toEqual({ limit: [25], offset: [50] });
  });
});

describe("GET /api/user/funnel/history", () => {
  const BAD_LIMITS = [...NOT_AN_INTEGER, "0", "-1", "366"];

  it("returns 400 for ?limit=1.5 without calling the database", async () => {
    const res = await getFunnelHistory(get("/api/user/funnel/history?limit=1.5"));
    expect(res.status).toBe(400);
    expect(await errorOf(res)).toBe("Invalid query parameters");
    expect(mockDbCall).not.toHaveBeenCalled();
  });

  it.each(BAD_LIMITS)("returns 400 for ?limit=%s without calling the database", async (limit) => {
    const res = await getFunnelHistory(get(`/api/user/funnel/history?limit=${limit}`));
    expect(res.status).toBe(400);
    expect(mockDbCall).not.toHaveBeenCalled();
  });

  it("queries the database for the largest limit", async () => {
    const res = await getFunnelHistory(get("/api/user/funnel/history?limit=365"));
    // The stub database throws on any call, which the route turns into its 500.
    expect(res.status).toBe(500);
    expect(mockDbCall).toHaveBeenCalledWith("select");
  });

  it("keeps limit 90 when it is missing", async () => {
    const log = runQueries();
    const res = await getFunnelHistory(get("/api/user/funnel/history"));
    expect(res.status).toBe(200);
    expect(log.limit).toEqual([90]);
  });

  it("passes a valid limit to the query", async () => {
    const log = runQueries();
    const res = await getFunnelHistory(get("/api/user/funnel/history?limit=5"));
    expect(res.status).toBe(200);
    expect(log.limit).toEqual([5]);
  });
});

describe("GET /api/user/applications", () => {
  it("returns 400 for ?offset=10000000000000000000 without calling the database", async () => {
    const res = await getApplications(get("/api/user/applications?offset=10000000000000000000"));
    expect(res.status).toBe(400);
    expect(await errorOf(res)).toBe("Invalid query parameters");
    expect(mockDbCall).not.toHaveBeenCalled();
  });

  it.each(BAD_OFFSETS)(
    "returns 400 for ?offset=%s without calling the database",
    async (offset) => {
      const res = await getApplications(get(`/api/user/applications?offset=${offset}`));
      expect(res.status).toBe(400);
      expect(mockDbCall).not.toHaveBeenCalled();
    },
  );

  it.each([...NOT_AN_INTEGER, "0", "101"])(
    "returns 400 for ?limit=%s without calling the database",
    async (limit) => {
      const res = await getApplications(get(`/api/user/applications?limit=${limit}`));
      expect(res.status).toBe(400);
      expect(mockDbCall).not.toHaveBeenCalled();
    },
  );

  it("queries the database for the largest limit and offset", async () => {
    const res = await getApplications(get("/api/user/applications?limit=100&offset=2147483647"));
    // The stub database throws on any call, which the route turns into its 500.
    expect(res.status).toBe(500);
    expect(mockDbCall).toHaveBeenCalledWith("select");
  });

  it("keeps limit 50 and offset 0 when both are missing", async () => {
    const log = runQueries();
    const res = await getApplications(get("/api/user/applications"));
    expect(res.status).toBe(200);
    expect(log).toEqual({ limit: [50], offset: [0] });
    expect(await res.json()).toMatchObject({ limit: 50, offset: 0 });
  });
});

/**
 * GET /api/chat/sessions/[id]/messages loads a saved conversation for ChatPanel. It returns
 * at most 500 rows, and it took the OLDEST 500 (order by created_at asc, limit 500), so a
 * conversation with more rows reopened without its newest messages: the end of the chat was
 * missing and the next message went out after the wrong context (T-2998). It must return
 * the newest 500 rows, oldest first.
 *
 * The fake database applies the route's orderBy and limit to the rows, as Postgres would.
 */
const SESSION_ID = "0b6f3c8e-2f4d-4c1a-9a7e-5d3b2c1a0f9e";

type Row = { id: string; role: string; content: string; createdAt: Date };

let storedRows: Row[] = [];
let sessionOwned = true;

jest.mock("drizzle-orm", () => ({
  eq: () => ({}),
  and: () => ({}),
  asc: (column: unknown) => ({ column, direction: "asc" }),
  desc: (column: unknown) => ({ column, direction: "desc" }),
}));

jest.mock("@ever-hust/db", () => {
  const chatSessions = { table: "chat_sessions", id: "id", userId: "user_id" };
  const chatMessages = { table: "chat_messages", createdAt: "created_at" };
  type Order = { column: unknown; direction: "asc" | "desc" };
  const db = {
    select: () => ({
      from: (table: unknown) => {
        if (table === chatSessions) {
          return {
            where: () => ({
              limit: async () => (sessionOwned ? [{ id: SESSION_ID }] : []),
            }),
          };
        }
        let rows = [...storedRows];
        const query = {
          where: () => query,
          orderBy: (order: Order) => {
            if (order.column !== chatMessages.createdAt) throw new Error("unexpected orderBy");
            const sign = order.direction === "asc" ? 1 : -1;
            rows = rows.sort((a, b) => sign * (a.createdAt.getTime() - b.createdAt.getTime()));
            return query;
          },
          limit: async (n: number) => rows.slice(0, n),
        };
        return query;
      },
    }),
  };
  return { db, chatSessions, chatMessages };
});

jest.mock("../get-session-user", () => ({
  requireSessionUser: async () => ({ id: "user-1" }),
}));
jest.mock("../rate-limit", () => ({ applyRateLimit: () => null }));

import { GET } from "../../app/api/chat/sessions/[id]/messages/route";
import type { NextRequest } from "next/server";

const START = Date.parse("2026-11-01T09:00:00.000Z");

// `count` rows of one session, a second apart: r0 is the oldest.
function rows(count: number): Row[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `r${i}`,
    role: i % 2 === 0 ? "user" : "assistant",
    content: `Message ${i}`,
    createdAt: new Date(START + i * 1000),
  }));
}

async function load(): Promise<{ status: number; ids: string[] }> {
  const res = await GET(
    new Request(`http://localhost/api/chat/sessions/${SESSION_ID}/messages`) as unknown as NextRequest,
    { params: Promise.resolve({ id: SESSION_ID }) },
  );
  const body = (await res.json()) as { messages?: Array<{ id: string }> };
  return { status: res.status, ids: (body.messages ?? []).map((m) => m.id) };
}

describe("GET /api/chat/sessions/[id]/messages", () => {
  beforeEach(() => {
    storedRows = [];
    sessionOwned = true;
  });

  it("returns the newest 500 rows of a longer session, oldest first", async () => {
    // Stored out of order, as a table scan may return them.
    storedRows = rows(620).reverse();

    const { status, ids } = await load();

    expect(status).toBe(200);
    expect(ids).toHaveLength(500);
    expect(ids[0]).toBe("r120");
    expect(ids[ids.length - 1]).toBe("r619");
    expect(ids).toEqual(rows(620).slice(120).map((r) => r.id));
  });

  it("returns every row of a shorter session, oldest first", async () => {
    storedRows = [...rows(4)].reverse();

    const { status, ids } = await load();

    expect(status).toBe(200);
    expect(ids).toEqual(["r0", "r1", "r2", "r3"]);
  });

  it("returns exactly 500 rows in time order", async () => {
    storedRows = rows(500);

    const { ids } = await load();

    expect(ids).toEqual(rows(500).map((r) => r.id));
  });

  it("answers 404 for a session the user does not own", async () => {
    sessionOwned = false;
    storedRows = rows(3);

    const { status } = await load();

    expect(status).toBe(404);
  });
});

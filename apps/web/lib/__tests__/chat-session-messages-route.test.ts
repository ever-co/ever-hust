/**
 * GET /api/chat/sessions/[id]/messages loads a saved conversation for ChatPanel. It returns
 * at most 500 rows, and it took the OLDEST 500 (order by created_at asc, limit 500), so a
 * conversation with more rows reopened without its newest messages: the end of the chat was
 * missing and the next message went out after the wrong context (T-2998). It must return
 * the newest 500 rows, oldest first.
 *
 * A turn's user and assistant rows are saved in one INSERT, so they share created_at, and
 * Postgres returns tied rows in any order: reversing a newest-first list put most answers
 * above their question. The route breaks ties on ctid, the row's place in the table.
 *
 * The fake database applies the route's orderBy and limit to the rows, as Postgres would.
 * A row's ctid is its place in `storedRows`; rows that tie on every order key keep the
 * order they are stored in, as a scan of the table returns them.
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
  sql: (strings: TemplateStringsArray) => strings.join(""),
}));

jest.mock("@ever-hust/db", () => {
  const chatSessions = { table: "chat_sessions", id: "id", userId: "user_id" };
  const chatMessages = { table: "chat_messages", createdAt: "created_at" };
  type Order = { column: unknown; direction: "asc" | "desc" };
  type Stored = Row & { ctid: number };
  const key = (row: Stored, column: unknown): number => {
    if (column === chatMessages.createdAt) return row.createdAt.getTime();
    if (column === "ctid") return row.ctid;
    throw new Error("unexpected orderBy");
  };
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
        let rows: Stored[] = storedRows.map((row, ctid) => ({ ...row, ctid }));
        const query = {
          where: () => query,
          orderBy: (...orders: Order[]) => {
            rows = rows.sort((a, b) => {
              for (const { column, direction } of orders) {
                const d = key(a, column) - key(b, column);
                if (d !== 0) return direction === "asc" ? d : -d;
              }
              return 0;
            });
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

  it("keeps each question above its answer when a turn's rows share created_at", async () => {
    // useChatPersistence saves a turn's user and assistant message in one INSERT: one now().
    // 300 turns: more than 500 rows, so the newest 250 turns come back.
    const turns = (count: number): Row[] =>
      rows(count * 2).map((r, i) => ({ ...r, createdAt: new Date(START + Math.floor(i / 2) * 1000) }));
    storedRows = turns(300);

    const { ids } = await load();

    expect(ids).toHaveLength(500);
    expect(ids).toEqual(turns(300).slice(100).map((r) => r.id));
  });

  it("keeps save order when one save held two turns", async () => {
    // A failed save is sent again with the next turn: four rows, one created_at.
    storedRows = rows(8).map((r, i) => ({ ...r, createdAt: new Date(START + Math.floor(i / 4) * 1000) }));

    const { ids } = await load();

    expect(ids).toEqual(["r0", "r1", "r2", "r3", "r4", "r5", "r6", "r7"]);
  });

  it("answers 404 for a session the user does not own", async () => {
    sessionOwned = false;
    storedRows = rows(3);

    const { status } = await load();

    expect(status).toBe(404);
  });
});

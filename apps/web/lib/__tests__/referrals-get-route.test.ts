/**
 * GET /api/referrals: the code the settings card shares is the user's oldest pending
 * placeholder, the row GET creates with no referred email. Redeeming a code credits its row,
 * so a card that kept showing the first row's code (any status, no ORDER BY) shared a used
 * code after the first friend signed up, and every later friend's redeem failed. With invite
 * rows present, the first row could also be a code made for one invited email.
 */
import type { FakeReferralsDb } from "./fake-referrals-db";

let mockUserId = "user-1";

jest.mock("@ever-hust/db", () =>
  jest.requireActual<typeof import("./fake-referrals-db")>("./fake-referrals-db").everHustDb,
);
jest.mock("drizzle-orm", () =>
  jest.requireActual<typeof import("./fake-referrals-db")>("./fake-referrals-db").drizzleOrm,
);
jest.mock("../get-session-user", () => ({
  requireSessionUser: async () => ({ id: mockUserId }),
}));
jest.mock("../rate-limit", () => ({ applyRateLimit: () => null }));

import { resetFakeDb } from "./fake-referrals-db";
import { GET } from "../../app/api/referrals/route";
import { POST as redeemPost } from "../../app/api/referrals/redeem/route";

type ReferralsBody = {
  referralCode: string;
  referrals: {
    id: number;
    referredEmail: string | null;
    status: string;
    referralCode: string | null;
  }[];
  credits: { balance: number; totalEarned: number; totalSpent: number };
};

async function getAs(userId: string): Promise<ReferralsBody> {
  mockUserId = userId;
  const res = await GET(new Request("http://localhost/api/referrals"));
  expect(res.status).toBe(200);
  return (await res.json()) as ReferralsBody;
}

function redeemAs(userId: string, code: string) {
  mockUserId = userId;
  return redeemPost(
    new Request("http://localhost/api/referrals/redeem", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code }),
    }),
  );
}

const usedAt = new Date("2026-11-30T10:00:00Z");

describe("GET /api/referrals", () => {
  let db: FakeReferralsDb;

  const referralInserts = () =>
    db.log.filter((e) => e.kind === "insert" && e.table === "referrals");

  beforeEach(() => {
    db = resetFakeDb();
  });

  it("returns a new pending code once a friend redeemed the placeholder, so the next friend is credited too", async () => {
    const first = await getAs("user-1");
    expect((await redeemAs("user-2", first.referralCode)).status).toBe(200);

    const second = await getAs("user-1");

    expect(second.referralCode).not.toBe(first.referralCode);
    expect(db.referralRows.find((r) => r.referralCode === second.referralCode)).toMatchObject({
      referrerId: "user-1",
      referredEmail: null,
      status: "pending",
    });
    expect((await redeemAs("user-3", second.referralCode)).status).toBe(200);
    expect(db.creditRows.find((r) => r.userId === "user-1")).toMatchObject({
      balance: 100,
      totalEarned: 100,
    });
  });

  it("never returns an invite's code, even when the invite rows are older than the placeholder", async () => {
    db.seedReferral({
      referrerId: "user-1",
      referralCode: "INVITE1",
      referredEmail: "a@example.com",
    });
    db.seedReferral({ referrerId: "user-1", referralCode: "OWNCODE" });
    db.seedReferral({
      referrerId: "user-1",
      referralCode: "INVITE2",
      referredEmail: "b@example.com",
    });

    const body = await getAs("user-1");

    expect(body.referralCode).toBe("OWNCODE");
    expect(referralInserts()).toHaveLength(0);
  });

  it("creates a placeholder instead of returning an invite's code when the user has only invite rows", async () => {
    db.seedReferral({
      referrerId: "user-1",
      referralCode: "INVITE1",
      referredEmail: "a@example.com",
    });
    db.seedReferral({
      referrerId: "user-1",
      referralCode: "INVITE2",
      referredEmail: "b@example.com",
    });

    const body = await getAs("user-1");

    expect(["INVITE1", "INVITE2"]).not.toContain(body.referralCode);
    expect(db.referralRows.find((r) => r.referralCode === body.referralCode)).toMatchObject({
      referrerId: "user-1",
      referredEmail: null,
      status: "pending",
    });
  });

  it("returns the same pending code on every GET and creates no row while it is pending", async () => {
    // A placeholder a friend already redeemed, an invite, then the pending placeholder.
    db.seedReferral({
      referrerId: "user-1",
      referralCode: "USEDAA",
      referredUserId: "user-9",
      status: "credited",
      creditAmount: 50,
      completedAt: usedAt,
    });
    db.seedReferral({
      referrerId: "user-1",
      referralCode: "INVITE1",
      referredEmail: "a@example.com",
    });
    db.seedReferral({ referrerId: "user-1", referralCode: "OWNCODE" });

    const codes = [];
    for (let i = 0; i < 3; i++) codes.push((await getAs("user-1")).referralCode);

    expect(codes).toEqual(["OWNCODE", "OWNCODE", "OWNCODE"]);
    expect(referralInserts()).toHaveLength(0);
  });

  it("keeps the code it created for a new user on the next GET", async () => {
    const first = await getAs("user-1");
    const second = await getAs("user-1");

    expect(second.referralCode).toBe(first.referralCode);
    expect(referralInserts()).toHaveLength(1);
  });

  it("returns the oldest pending placeholder when there are several", async () => {
    // Inserted out of id order: the oldest row (lowest id) wins, not the first one found.
    db.seedReferral({ id: 7, referrerId: "user-1", referralCode: "NEWER7" });
    db.seedReferral({ id: 3, referrerId: "user-1", referralCode: "OLDER3" });

    const body = await getAs("user-1");

    expect(body.referralCode).toBe("OLDER3");
  });

  it("still lists every referral row and the credit balance", async () => {
    db.seedReferral({
      referrerId: "user-1",
      referralCode: "USEDAA",
      referredUserId: "user-9",
      status: "credited",
      creditAmount: 50,
      completedAt: usedAt,
    });
    db.seedReferral({
      referrerId: "user-1",
      referralCode: "INVITE1",
      referredEmail: "a@example.com",
    });
    db.seedCredits({ userId: "user-1", balance: 50, totalEarned: 50, totalSpent: 0 });

    const body = await getAs("user-1");

    expect(body.referrals.map((r) => [r.referredEmail, r.status])).toEqual([
      [null, "credited"],
      ["a@example.com", "pending"],
    ]);
    expect(body.credits).toEqual({ balance: 50, totalEarned: 50, totalSpent: 0 });
  });

  // T-3017: the link of an invite lived only in the card's state after POST /invite, so after
  // a reload the invite showed as Pending with no way to copy its link again.
  it("returns each pending invite's code on its row, and no code on any other row", async () => {
    db.seedReferral({
      referrerId: "user-1",
      referralCode: "USEDAA",
      referredUserId: "user-9",
      status: "credited",
      creditAmount: 50,
      completedAt: usedAt,
    });
    db.seedReferral({
      referrerId: "user-1",
      referralCode: "INVITE1",
      referredEmail: "a@example.com",
    });
    db.seedReferral({
      referrerId: "user-1",
      referralCode: "INVITE2",
      referredEmail: "b@example.com",
      referredUserId: "user-8",
      status: "credited",
      creditAmount: 50,
      completedAt: usedAt,
    });
    db.seedReferral({ referrerId: "user-1", referralCode: "OWNCODE" });
    db.seedReferral({
      referrerId: "user-2",
      referralCode: "OTHERS1",
      referredEmail: "c@example.com",
    });

    const body = await getAs("user-1");

    expect(body.referrals.map((r) => [r.referredEmail, r.status, r.referralCode])).toEqual([
      [null, "credited", null],
      ["a@example.com", "pending", "INVITE1"],
      ["b@example.com", "credited", null],
      // The placeholder's code comes only through the top-level referralCode.
      [null, "pending", null],
    ]);
    expect(body.referralCode).toBe("OWNCODE");
    expect(JSON.stringify(body)).not.toContain("OTHERS1");
  });

  it("keeps an invite's code after a reload, so its link can be copied again", async () => {
    db.seedReferral({
      referrerId: "user-1",
      referralCode: "INVITE1",
      referredEmail: "a@example.com",
    });

    const first = await getAs("user-1");
    const second = await getAs("user-1");

    const invite = (b: ReferralsBody) =>
      b.referrals.find((r) => r.referredEmail === "a@example.com");
    expect(invite(first)?.referralCode).toBe("INVITE1");
    expect(invite(second)?.referralCode).toBe("INVITE1");
  });
});

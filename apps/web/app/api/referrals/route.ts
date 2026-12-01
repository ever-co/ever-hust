import { db } from "@ever-hust/db";
import { referrals, referralCredits } from "@ever-hust/db";
import { and, asc, eq, isNull } from "drizzle-orm";
import type { NextResponse } from "next/server";
import { requireSessionUser } from "../../../lib/get-session-user";
import { applyRateLimit } from "../../../lib/rate-limit";
import { apiSuccess, apiError } from "../../../lib/api-response";
import { generateReferralCode } from "../../../lib/referral-utils";

// GET /api/referrals - Get user's referrals + credit balance
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export async function GET(req: Request) {
  let user;
  try {
    user = await requireSessionUser();
  } catch (response) {
    return response as NextResponse;
  }
  const userId = user.id;

  const rateLimited = applyRateLimit(userId, "authenticated");
  if (rateLimited) return rateLimited;

  try {
    // Get all referrals for this user
    const userReferrals = await db
      .select()
      .from(referrals)
      .where(eq(referrals.referrerId, userId))
      .limit(500);

    // Get or create referral credits row
    let credits = await db
      .select()
      .from(referralCredits)
      .where(eq(referralCredits.userId, userId))
      .limit(1);

    if (credits.length === 0) {
      await db
        .insert(referralCredits)
        .values({ userId })
        .onConflictDoNothing();
      credits = await db
        .select()
        .from(referralCredits)
        .where(eq(referralCredits.userId, userId))
        .limit(1);
    }

    const creditsRow = credits[0];

    // The code the settings card shares is the user's oldest pending
    // placeholder: a row with no referred email that this route creates.
    // Redeeming a code credits its row, so once a friend has used it the user
    // gets a new placeholder, and later friends are credited too. Invite rows
    // (POST /api/referrals/invite) hold a code made for one email and are
    // never returned as this code; a pending invite's code is on its own row.
    const [placeholder] = await db
      .select({ referralCode: referrals.referralCode })
      .from(referrals)
      .where(
        and(
          eq(referrals.referrerId, userId),
          isNull(referrals.referredEmail),
          eq(referrals.status, "pending"),
        ),
      )
      .orderBy(asc(referrals.id))
      .limit(1);

    let referralCode: string;
    if (placeholder) {
      referralCode = placeholder.referralCode;
    } else {
      // Generate a unique code, retrying on collision
      let code = generateReferralCode();
      let attempts = 0;
      const maxAttempts = 10;
      while (attempts < maxAttempts) {
        const existing = await db
          .select({ id: referrals.id })
          .from(referrals)
          .where(eq(referrals.referralCode, code))
          .limit(1);
        if (existing.length === 0) break;
        code = generateReferralCode();
        attempts++;
      }
      if (attempts >= maxAttempts) {
        return apiError("Failed to generate unique referral code. Please try again.");
      }
      referralCode = code;

      // Create a placeholder referral record to store the user's code
      await db.insert(referrals).values({
        referrerId: userId,
        referralCode,
        status: "pending",
      });
    }

    return apiSuccess({
      referralCode,
      referrals: userReferrals.map((r) => ({
        id: r.id,
        referredEmail: r.referredEmail,
        status: r.status,
        // A pending invite's own code, so the card can show its link again
        // after a reload (POST /invite returns it only once). Rows are the
        // caller's own (referrerId above). Every other row gets null: a used
        // code is no use to share, and the placeholder's code is the
        // top-level referralCode.
        referralCode:
          r.referredEmail !== null && r.status === "pending"
            ? r.referralCode
            : null,
        creditAmount: r.creditAmount,
        createdAt: r.createdAt.toISOString(),
        completedAt: r.completedAt?.toISOString() ?? null,
      })),
      credits: {
        balance: creditsRow?.balance ?? 0,
        totalEarned: creditsRow?.totalEarned ?? 0,
        totalSpent: creditsRow?.totalSpent ?? 0,
      },
    });
  } catch (err) {
    console.error(
      "[api/referrals] GET failed:",
      err instanceof Error ? err.message : err,
    );
    return apiError("Failed to load referral data");
  }
}

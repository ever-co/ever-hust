"use client";

import { useState, useCallback, useRef, useEffect } from "react";
import {
  Gift,
  Copy,
  Check,
  Share2,
  Loader2,
  Users,
  Coins,
  Send,
} from "lucide-react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Badge } from "@ever-hust/ui/badge";
import { Button } from "@ever-hust/ui/button";
import { Card } from "@ever-hust/ui/card";
import { Input } from "@ever-hust/ui/input";
import { Separator } from "@ever-hust/ui/separator";
import { toast } from "sonner";
import { APP_NAME } from "@ever-hust/utils";
import { buildReferralLink } from "@/lib/referral-link";

interface Referral {
  id: number;
  referredEmail: string | null;
  status: string;
  /** Set only on a pending invite: the code its link carries. */
  referralCode: string | null;
  creditAmount: number;
  createdAt: string;
  completedAt: string | null;
}

interface ReferralCredits {
  balance: number;
  totalEarned: number;
  totalSpent: number;
}

interface ReferralData {
  referralCode: string;
  referrals: Referral[];
  credits: ReferralCredits;
}

/** What POST /api/referrals/invite answers (201): a new code for that email. */
interface ReferralInvite {
  referralCode: string;
  referralLink: string;
  email: string;
}

function getStatusBadgeVariant(
  status: string,
): "default" | "secondary" | "outline" {
  switch (status) {
    case "credited":
      return "default";
    case "signed_up":
      return "outline";
    default:
      return "secondary";
  }
}

function getStatusLabel(status: string): string {
  switch (status) {
    case "credited":
      return "Credited";
    case "signed_up":
      return "Signed Up";
    default:
      return "Pending";
  }
}

export function ReferralProgramCard() {
  const queryClient = useQueryClient();
  const [inviteEmail, setInviteEmail] = useState("");
  // The route sends no email, so the user passes this link on themselves.
  const [lastInvite, setLastInvite] = useState<ReferralInvite | null>(null);
  const [copiedLink, setCopiedLink] = useState<string | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout>>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const { data, isLoading: loading } = useQuery<ReferralData>({
    queryKey: ["referrals"],
    queryFn: async ({ signal }) => {
      const res = await fetch("/api/referrals", { signal });
      if (!res.ok) throw new Error("Failed to load referral data");
      return res.json() as Promise<ReferralData>;
    },
  });

  const inviteMutation = useMutation({
    mutationFn: async (email: string): Promise<ReferralInvite> => {
      const res = await fetch("/api/referrals/invite", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      if (!res.ok) {
        const errorData = (await res.json()) as { error?: string };
        throw new Error(errorData.error ?? "Failed to create invite");
      }
      return (await res.json()) as ReferralInvite;
    },
    onSuccess: (invite) => {
      setLastInvite(invite);
      toast.success(`Invite link for ${invite.email} is ready to share`);
      setInviteEmail("");
      queryClient.invalidateQueries({ queryKey: ["referrals"] });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to create invite");
    },
  });

  const referralLink =
    typeof window !== "undefined" && data
      ? buildReferralLink(window.location.origin, data.referralCode)
      : "";

  const copyLink = useCallback(async (link: string) => {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      setCopiedLink(link);
      toast.success("Referral link copied to clipboard");
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopiedLink(null), 2000);
    } catch {
      toast.error("Failed to copy link");
    }
  }, []);

  const shareLink = useCallback(
    async (link: string) => {
      if (!link) return;
      if (navigator.share) {
        try {
          await navigator.share({
            title: `Join ${APP_NAME}`,
            // Only the referrer is credited when the friend redeems the code
            // (api/referrals/redeem), so this promises the friend nothing.
            text: `Check out ${APP_NAME} - an AI-powered job search platform! Sign up with my referral link.`,
            url: link,
          });
        } catch (err) {
          // User cancelled share — not an error
          if (err instanceof Error && err.name !== "AbortError") {
            toast.error("Failed to share");
          }
        }
      } else {
        await copyLink(link);
      }
    },
    [copyLink],
  );

  const handleCopy = useCallback(
    () => copyLink(referralLink),
    [copyLink, referralLink],
  );
  const handleShare = useCallback(
    () => shareLink(referralLink),
    [shareLink, referralLink],
  );
  const copied = !!referralLink && copiedLink === referralLink;
  const inviteCopied = !!lastInvite && copiedLink === lastInvite.referralLink;

  const handleInvite = useCallback(() => {
    const trimmed = inviteEmail.trim();
    if (!trimmed) return;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      toast.error("Please enter a valid email address");
      return;
    }
    inviteMutation.mutate(trimmed);
  }, [inviteEmail, inviteMutation]);

  // Compute stats from referrals (exclude the placeholder entry without an email).
  // Each invite row is a link the user created: api/referrals/invite sends nothing.
  const inviteLinksCreated = data
    ? data.referrals.filter((r) => r.referredEmail !== null).length
    : 0;
  const successfulReferrals = data
    ? data.referrals.filter(
        (r) => r.status === "signed_up" || r.status === "credited",
      ).length
    : 0;

  if (loading) {
    return (
      <Card id="referrals" className="p-6">
        <h2 className="flex items-center gap-2 text-lg font-semibold">
          <Gift className="h-5 w-5" aria-hidden="true" />
          Referral Program
        </h2>
        <div className="mt-4 flex items-center justify-center py-8">
          <Loader2
            className="h-6 w-6 animate-spin text-muted-foreground"
            aria-hidden="true"
          />
          <span className="sr-only">Loading referral data...</span>
        </div>
      </Card>
    );
  }

  return (
    <Card id="referrals" className="p-6">
      <h2 className="flex items-center gap-2 text-lg font-semibold">
        <Gift className="h-5 w-5" aria-hidden="true" />
        Referral Program
      </h2>
      <p className="mt-1 text-xs text-muted-foreground">
        Invite friends to {APP_NAME} and earn credits when they sign up.
      </p>

      <div className="mt-4">
        {/* Referral Link */}
        <div>
          <p className="text-sm font-medium">Your Referral Link</p>
          <div className="mt-1.5 flex gap-2">
            <Input
              readOnly
              value={referralLink}
              className="font-mono text-xs"
              onClick={handleCopy}
              aria-label="Referral link"
            />
            <Button
              variant="outline"
              size="icon"
              onClick={handleCopy}
              aria-label={copied ? "Copied" : "Copy referral link"}
              className="shrink-0"
            >
              {copied ? (
                <Check className="h-4 w-4" aria-hidden="true" />
              ) : (
                <Copy className="h-4 w-4" aria-hidden="true" />
              )}
            </Button>
            <Button
              variant="outline"
              size="icon"
              onClick={handleShare}
              aria-label="Share referral link"
              className="shrink-0"
            >
              <Share2 className="h-4 w-4" aria-hidden="true" />
            </Button>
          </div>
        </div>

        <Separator className="my-4" />

        {/* Credit Balance */}
        <div>
          <p className="text-sm font-medium">Credit Balance</p>
          <div className="mt-2 grid grid-cols-3 gap-3">
            <div className="rounded-md border p-3 text-center">
              <Coins
                className="mx-auto h-4 w-4 text-muted-foreground"
                aria-hidden="true"
              />
              <p className="mt-1 text-lg font-semibold">
                {data?.credits.balance ?? 0}
              </p>
              <p className="text-[10px] text-muted-foreground">Available</p>
            </div>
            <div className="rounded-md border p-3 text-center">
              <p className="mt-1 text-lg font-semibold text-green-600 dark:text-green-400">
                {data?.credits.totalEarned ?? 0}
              </p>
              <p className="text-[10px] text-muted-foreground">Total Earned</p>
            </div>
            <div className="rounded-md border p-3 text-center">
              <p className="mt-1 text-lg font-semibold">
                {data?.credits.totalSpent ?? 0}
              </p>
              <p className="text-[10px] text-muted-foreground">Total Spent</p>
            </div>
          </div>
        </div>

        <Separator className="my-4" />

        {/* Invite by Email */}
        <div>
          <p className="text-sm font-medium">Invite a Friend</p>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Enter your friend&apos;s email to create their own invite link. We
            don&apos;t email it: copy or share it with them.
          </p>
          <div className="mt-2 flex gap-2">
            <Input
              type="email"
              placeholder="friend@example.com"
              value={inviteEmail}
              onChange={(e) => setInviteEmail(e.target.value)}
              maxLength={320}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  handleInvite();
                }
              }}
              disabled={inviteMutation.isPending}
              aria-label="Friend's email address"
            />
            <Button
              onClick={handleInvite}
              disabled={inviteMutation.isPending || !inviteEmail.trim()}
              className="shrink-0"
            >
              {inviteMutation.isPending ? (
                <Loader2
                  className="mr-1.5 h-4 w-4 animate-spin"
                  aria-hidden="true"
                />
              ) : (
                <Send className="mr-1.5 h-4 w-4" aria-hidden="true" />
              )}
              Invite
            </Button>
          </div>
          {lastInvite && (
            <div className="mt-3">
              <p className="text-xs text-muted-foreground">
                Invite link for{" "}
                <span className="font-medium text-foreground">
                  {lastInvite.email}
                </span>
              </p>
              <div className="mt-1.5 flex gap-2">
                <Input
                  readOnly
                  value={lastInvite.referralLink}
                  className="font-mono text-xs"
                  onClick={() => copyLink(lastInvite.referralLink)}
                  aria-label={`Invite link for ${lastInvite.email}`}
                />
                <Button
                  variant="outline"
                  size="icon"
                  onClick={() => copyLink(lastInvite.referralLink)}
                  aria-label={inviteCopied ? "Copied" : "Copy invite link"}
                  className="shrink-0"
                >
                  {inviteCopied ? (
                    <Check className="h-4 w-4" aria-hidden="true" />
                  ) : (
                    <Copy className="h-4 w-4" aria-hidden="true" />
                  )}
                </Button>
                <Button
                  variant="outline"
                  size="icon"
                  onClick={() => shareLink(lastInvite.referralLink)}
                  aria-label="Share invite link"
                  className="shrink-0"
                >
                  <Share2 className="h-4 w-4" aria-hidden="true" />
                </Button>
              </div>
            </div>
          )}
        </div>

        <Separator className="my-4" />

        {/* Stats */}
        <div className="flex items-center gap-4 text-sm">
          <div className="flex items-center gap-1.5 text-muted-foreground">
            <Send className="h-3.5 w-3.5" aria-hidden="true" />
            <span>
              {inviteLinksCreated} invite link
              {inviteLinksCreated !== 1 ? "s" : ""} created
            </span>
          </div>
          <div className="flex items-center gap-1.5 text-muted-foreground">
            <Users className="h-3.5 w-3.5" aria-hidden="true" />
            <span>
              {successfulReferrals} successful referral
              {successfulReferrals !== 1 ? "s" : ""}
            </span>
          </div>
        </div>

        {/* Referral List */}
        {inviteLinksCreated > 0 && (
          <>
            <Separator className="my-4" />
            <div>
              <p className="text-sm font-medium">Your Referrals</p>
              <div className="mt-2 space-y-2">
                {data?.referrals
                  .filter((r) => r.referredEmail !== null)
                  .map((referral) => {
                    // A pending invite keeps its link after a reload: GET
                    // returns its code, so the user can still pass it on.
                    const inviteLink =
                      referral.status === "pending" &&
                      referral.referralCode &&
                      typeof window !== "undefined"
                        ? buildReferralLink(
                            window.location.origin,
                            referral.referralCode,
                          )
                        : "";
                    const rowCopied = !!inviteLink && copiedLink === inviteLink;
                    return (
                      <div
                        key={referral.id}
                        className="flex items-center justify-between rounded-md border px-3 py-2"
                      >
                        <div className="min-w-0">
                          <p className="truncate text-sm">
                            {referral.referredEmail}
                          </p>
                          <p className="text-[10px] text-muted-foreground">
                            {new Date(referral.createdAt).toLocaleDateString()}
                            {referral.creditAmount > 0 &&
                              ` — ${referral.creditAmount} credits`}
                          </p>
                          {inviteLink && (
                            <p className="truncate font-mono text-[10px] text-muted-foreground">
                              {inviteLink}
                            </p>
                          )}
                        </div>
                        <div className="ml-2 flex shrink-0 items-center gap-1">
                          {inviteLink && (
                            <>
                              <Button
                                variant="ghost"
                                size="icon"
                                onClick={() => copyLink(inviteLink)}
                                aria-label={`Copy link for ${referral.referredEmail}`}
                                className="h-7 w-7"
                              >
                                {rowCopied ? (
                                  <Check className="h-3.5 w-3.5" aria-hidden="true" />
                                ) : (
                                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                                )}
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon"
                                onClick={() => shareLink(inviteLink)}
                                aria-label={`Share link for ${referral.referredEmail}`}
                                className="h-7 w-7"
                              >
                                <Share2 className="h-3.5 w-3.5" aria-hidden="true" />
                              </Button>
                            </>
                          )}
                          <Badge
                            variant={getStatusBadgeVariant(referral.status)}
                            className="shrink-0 text-[10px]"
                          >
                            {getStatusLabel(referral.status)}
                          </Badge>
                        </div>
                      </div>
                    );
                  })}
              </div>
            </div>
          </>
        )}
      </div>
    </Card>
  );
}

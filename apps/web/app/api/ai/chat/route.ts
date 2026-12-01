// Allow long-running AI streaming responses (Vercel serverless default is 10s).
// Segment config exports must be literal values for Next.js static analysis.
export const maxDuration = 60;

import { MAX_CHAT_PAYLOAD_CHARS } from "@/lib/constants";
import { chatMessagePayloadChars } from "@/lib/chat-history-window";

import { createOrchestratorStream, getModelWithSelection, getOrgAiConfig, mergeOrgConfig, ensureMonthlyGrant, getCreditBalance, type FallbackState } from "@ever-hust/ai";
import type { ByokProviderId } from "@ever-hust/plugin";
import type { ChatMessageMetadata } from "@/lib/chat-metadata";
import { db, users, organizationMembers } from "@ever-hust/db";
import { convertToModelMessages, type UIMessage } from "ai";
import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import {
  checkSubscription,
  checkMessageLimit,
} from "../../../../lib/subscription-gate";
import { requireSessionUser } from "../../../../lib/get-session-user";
import { chatRequestSchema } from "../../../../lib/api-schemas";
import { applyRateLimit } from "../../../../lib/rate-limit";
import { apiBadRequest, apiError, safeJsonParse } from "../../../../lib/api-response";
import { messageLimitMessage, outOfCreditsMessage } from "../../../../lib/payments";

type ChatPart = { type: string } & Record<string, unknown>;

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// Cache breakpoints are provider request options. On the platform key a client-chosen
// cache_control bills one-hour cache writes above the base price the credits meter, and
// extra breakpoints can make the provider refuse the call, so only the server may set them.
const CACHE_CONTROL_KEYS = new Set(["cache_control", "cacheControl"]);

// JSON.parse keeps a "__proto__" key as an own property. Assigned with `obj[key] = value` it sets
// the object's prototype instead, and the providers read `providerOptions.openrouter` (or
// `.anthropic`) through that prototype, so a cache_control under it reached the request.
const isDroppedKey = ([key]: [string, unknown]) =>
  CACHE_CONTROL_KEYS.has(key) || key === "__proto__";

// Provider metadata is { [provider]: { [option]: value } }. Keep everything but the cache keys
// (reasoning signatures and details must go back to the provider unchanged). Object.fromEntries
// defines own properties, so no key can set a prototype.
function withoutCacheControl(metadata: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(metadata)
      .filter((entry) => !isDroppedKey(entry))
      .map(([provider, options]) => [
        provider,
        isPlainObject(options)
          ? Object.fromEntries(Object.entries(options).filter((entry) => !isDroppedKey(entry)))
          : options,
      ]),
  );
}

// convertToModelMessages turns a part's providerMetadata (a tool part's callProviderMetadata)
// into providerOptions on the model message, so client parts must not choose them. The schema
// already allows only text parts with a string text in a user message.
function sanitizeChatPart(role: "user" | "assistant", part: ChatPart): ChatPart {
  if (role === "user") return { type: part.type, text: part.text };
  const { providerMetadata, callProviderMetadata, ...rest } = part;
  if (part.type === "text") return rest;
  const clean: ChatPart = rest;
  if (isPlainObject(providerMetadata)) clean.providerMetadata = withoutCacheControl(providerMetadata);
  if (isPlainObject(callProviderMetadata)) {
    clean.callProviderMetadata = withoutCacheControl(callProviderMetadata);
  }
  return clean;
}

export async function POST(req: Request) {
  let user;
  try {
    user = await requireSessionUser();
  } catch (response) {
    return response as NextResponse;
  }
  const userId = user.id;

  // API rate limiting (30 req/min for chat)
  const rateLimited = applyRateLimit(userId, "chat");
  if (rateLimited) return rateLimited;

  const jsonResult = await safeJsonParse(req);
  if (!jsonResult.ok) return jsonResult.response;
  const parsed = chatRequestSchema.safeParse(jsonResult.data);
  if (!parsed.success) {
    return apiBadRequest("Invalid request body", parsed.error.flatten());
  }

  // Guard against oversized payloads: 100 messages of up to 200 parts each could
  // otherwise carry megabytes. Cap the aggregate at 500K chars (~500KB) to avoid
  // excessive memory and token costs. chatMessagePayloadChars measures the whole of what
  // each message hands the model (parts, or the legacy content), and ChatPanel trims the
  // history with the same measure (trimChatHistory), so only a newest turn that is too
  // large by itself gets here.
  const totalChars = parsed.data.messages.reduce(
    (sum, m) => sum + chatMessagePayloadChars(m),
    0
  );
  if (totalChars > MAX_CHAT_PAYLOAD_CHARS) {
    // limitType is what the chat panel keys on (lib/chat-error.ts) to show this message
    // without a Retry, which would send the same messages again.
    return apiBadRequest(
      "Total message content is too large. Please start a new conversation or remove older messages.",
      { limitType: "payload" },
    );
  }

  // Ensure every message has `parts` — the AI SDK's convertToModelMessages
  // accesses `message.parts.filter(...)` directly, so messages with only
  // `content` (no `parts`) would crash at runtime despite the `as UIMessage[]` cast.
  // Each part is rebuilt without client-chosen provider options (sanitizeChatPart).
  const uiMessages = parsed.data.messages.map((m) => ({
    ...m,
    parts: (m.parts ?? (m.content ? [{ type: "text", text: m.content }] : [])).map((p) =>
      sanitizeChatPart(m.role, p),
    ),
  })) as UIMessage[];

  try {
    const messages = await convertToModelMessages(uiMessages);

    const gate = await checkSubscription(userId);

    // Ensure streaming response is never cached (user-specific data)
    const responseHeaders = new Headers({
      "Cache-Control": "private, no-cache, no-store, must-revalidate",
    });
    if (!gate.isActive) {
      const { allowed, remaining } = await checkMessageLimit(userId);
      if (!allowed) {
        // limitType is what the chat banner keys on (lib/chat-error.ts), so the wording can
        // follow the payments flag without changing how the cap is recognised.
        return apiError(
          messageLimitMessage(),
          429,
          { limitType: "messages", remaining: 0 },
        );
      }

      // Pass remaining count to the streaming response
      responseHeaders.set("X-RateLimit-Remaining", String(remaining));
    }

    // Fetch actual user preferences for model selection (BYOK keys, preferred model)
    let preferences: {
      aiModel?: string;
      apiKeys?: Partial<Record<ByokProviderId, string>>;
    } | null = null;
    try {
      const userRow = await db
        .select({ preferences: users.preferences })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);

      preferences = (userRow[0]?.preferences as typeof preferences) ?? null;
    } catch (prefError) {
      console.warn(
        "[api/ai/chat] Failed to fetch user preferences, using defaults:",
        prefError instanceof Error ? prefError.message : prefError,
      );
    }

    // Check if the user belongs to an organization and merge org AI config
    let mergedPreferences: {
      aiModel?: string;
      apiKeys?: Partial<Record<ByokProviderId, string>>;
    } | null = preferences;
    // Org-only settings (an admin sets them on the org AI config page).
    let orgSettings: {
      orgSystemPrompt?: string;
      temperature?: number;
      maxOutputTokens?: number;
    } = {};
    try {
      const [membership] = await db
        .select({ organizationId: organizationMembers.organizationId })
        .from(organizationMembers)
        .where(eq(organizationMembers.userId, userId))
        .limit(1);

      if (membership) {
        const orgConfig = await getOrgAiConfig(membership.organizationId);
        if (orgConfig) {
          const merged = mergeOrgConfig(preferences, orgConfig);
          mergedPreferences = {
            aiModel: merged.preferredModel,
            apiKeys: merged.apiKeys,
          };
          orgSettings = {
            orgSystemPrompt: merged.customSystemPrompt,
            temperature: merged.temperature,
            maxOutputTokens: merged.maxTokens,
          };
        }
      }
    } catch (orgError) {
      console.warn(
        "[api/ai/chat] Failed to fetch org config, using user preferences only:",
        orgError instanceof Error ? orgError.message : orgError,
      );
    }

    // Flipped by the model wrapper when Hust's OpenRouter credits ran out and a
    // free model answered instead — surfaced to the UI as message metadata.
    const fallbackState: FallbackState = { usedFallback: false };
    // One pick gives the model and what to bill for it (keys are decrypted once).
    const { model, modelKey, isByok } = getModelWithSelection(
      {
        subscriptionStatus: gate.isActive ? "active" : "free",
        preferences: mergedPreferences,
      },
      { fallbackState },
    );

    // ── Credit metering (item 14) ────────────────────────────────────────────
    // Meter platform (Hust) model calls; BYOK calls (user's own key) are free.
    // Price the model actually served, not the saved aiModel string: a free
    // user's pro pick, a BYOK pick with no key and an unknown id all run the
    // tier default.
    const meterCredits = !isByok;

    if (meterCredits) {
      // Idempotent monthly free-credit grant for this user/tier.
      await ensureMonthlyGrant(userId, gate.isActive).catch(() => {});
      // Optional hard enforcement (off by default — track first, enforce when
      // confident). Set CREDITS_ENFORCED=true to block at zero balance.
      if (process.env.CREDITS_ENFORCED === "true") {
        const balance = await getCreditBalance(userId).catch(() => null);
        if (balance !== null && balance <= 0) {
          return NextResponse.json(
            {
              error: outOfCreditsMessage(),
              code: "INSUFFICIENT_CREDITS",
            },
            { status: 402 },
          );
        }
      }
    }

    // createOrchestratorStream is now async (fetches prompt from Langfuse)
    const result = await createOrchestratorStream({
      model,
      messages,
      userId,
      isSubscribed: gate.isActive,
      modelKey,
      meterCredits,
      fallbackState,
      ...orgSettings,
    });

    // UUID message ids so persisted assistant messages satisfy the chat_messages
    // UUID primary key (and the save route's id.uuid() schema).
    return result.toUIMessageStreamResponse({
      headers: responseHeaders,
      generateMessageId: () => crypto.randomUUID(),
      messageMetadata: (): ChatMessageMetadata | undefined =>
        fallbackState.usedFallback ? { aiFallback: "free-models" } : undefined,
    });
  } catch (error) {
    console.error(
      "[api/ai/chat] Error processing chat request:",
      error instanceof Error ? error.stack ?? error.message : error,
    );
    return apiError("Failed to process chat request");
  }
}

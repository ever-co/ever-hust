import { test, expect } from "@playwright/test";
import {
  DEFAULT_TEST_TIMEOUT_MS,
  MAX_RETRY_AFTER_MS,
  RATE_LIMIT_MARGIN_MS,
  RATE_LIMIT_WAIT_MS,
  retryOnceAfterRateLimit,
  sendWithRateLimitRetry,
  test as rateLimitTest,
  withRateLimitRetry,
  type RateLimitPage,
} from "./helpers/rate-limit";

// The helpers behind the authed specs' 429 handling (helpers/rate-limit.ts). No server or
// browser needed: they get fake responses and a fake page, and a sleep that records each wait
// instead of waiting.

function recordingSleep() {
  const waits: number[] = [];
  return {
    waits,
    sleep: async (ms: number) => {
      waits.push(ms);
    },
  };
}

function apiResponse(status: number, headers: Record<string, string> = {}) {
  return { status: () => status, headers: () => headers };
}

/** Answers with the given responses in order, repeating the last one, and counts the sends. */
function sender(...responses: ReturnType<typeof apiResponse>[]) {
  const sent = { count: 0 };
  const send = async () => {
    const res = responses[Math.min(sent.count, responses.length - 1)]!;
    sent.count++;
    return res;
  };
  return { sent, send };
}

const tooManyRequests = (retryAfter?: string) =>
  apiResponse(429, retryAfter === undefined ? {} : { "retry-after": retryAfter });

test.describe("rate-limit helpers: API requests", () => {
  test("a 429 followed by a 200 returns the 200 after the Retry-After wait", async () => {
    const { waits, sleep } = recordingSleep();
    const { sent, send } = sender(tooManyRequests("7"), apiResponse(200));

    const res = await sendWithRateLimitRetry("GET /api/user/profile", send, { sleep });

    expect(res.status()).toBe(200);
    expect(sent.count).toBe(2);
    expect(waits).toEqual([7_000 + RATE_LIMIT_MARGIN_MS]);
  });

  test("a missing or bad Retry-After waits the cap", async () => {
    for (const retryAfter of [
      undefined,
      "",
      "  ",
      "soon",
      "-3",
      "1.5",
      "0x10",
      "Infinity",
      "Tue, 01 Dec 2026 12:00:00 GMT",
    ]) {
      const { waits, sleep } = recordingSleep();
      const { send } = sender(tooManyRequests(retryAfter), apiResponse(200));

      const res = await sendWithRateLimitRetry("GET /api/user/profile", send, { sleep });

      expect(res.status(), `Retry-After ${JSON.stringify(retryAfter)}`).toBe(200);
      expect(waits, `Retry-After ${JSON.stringify(retryAfter)}`).toEqual([
        MAX_RETRY_AFTER_MS + RATE_LIMIT_MARGIN_MS,
      ]);
    }
  });

  test("a Retry-After longer than the window waits the cap", async () => {
    const { waits, sleep } = recordingSleep();
    const { send } = sender(tooManyRequests("3600"), apiResponse(200));

    await sendWithRateLimitRetry("GET /api/user/profile", send, { sleep });

    expect(waits).toEqual([MAX_RETRY_AFTER_MS + RATE_LIMIT_MARGIN_MS]);
  });

  test("a non-429 response returns at once", async () => {
    for (const status of [200, 201, 204, 400, 401, 404, 500, 503]) {
      const { waits, sleep } = recordingSleep();
      const { sent, send } = sender(apiResponse(status, { "retry-after": "5" }));

      const res = await sendWithRateLimitRetry("GET /api/user/profile", send, { sleep });

      expect(res.status()).toBe(status);
      expect(sent.count, `status ${status}`).toBe(1);
      expect(waits, `status ${status}`).toEqual([]);
    }
  });

  test("keeps waiting while the answer is 429, for one window in all, then returns the 429", async () => {
    // Retry-After frees only the oldest request's slot, so a second 429 can follow. Every request
    // made before the first 429 has left the window one window later, so the waits stop there.
    const { waits, sleep } = recordingSleep();
    const { sent, send } = sender(tooManyRequests("20"));

    const res = await sendWithRateLimitRetry("GET /api/user/profile", send, { sleep });

    expect(res.status()).toBe(429);
    expect(waits).toEqual([25_000, 25_000, 15_000]);
    expect(waits.reduce((sum, ms) => sum + ms, 0)).toBe(RATE_LIMIT_WAIT_MS);
    expect(sent.count).toBe(4);
  });

  test("a second 429 is waited out too", async () => {
    const { waits, sleep } = recordingSleep();
    const { sent, send } = sender(tooManyRequests("1"), tooManyRequests("2"), apiResponse(200));

    const res = await sendWithRateLimitRetry("PATCH /api/user/applications/1", send, { sleep });

    expect(res.status()).toBe(200);
    expect(sent.count).toBe(3);
    expect(waits).toEqual([1_000 + RATE_LIMIT_MARGIN_MS, 2_000 + RATE_LIMIT_MARGIN_MS]);
  });
});

/** Stands in for Playwright's APIRequestContext: each first send of a request answers 429. */
class FakeRequest {
  readonly sent: string[] = [];
  disposed = false;

  private answer(label: string) {
    this.sent.push(label);
    return this.sent.filter((sent) => sent === label).length === 1
      ? tooManyRequests("2")
      : apiResponse(200);
  }

  async get(url: string) {
    return this.answer(`GET ${url}`);
  }
  async post(url: string) {
    return this.answer(`POST ${url}`);
  }
  async put(url: string) {
    return this.answer(`PUT ${url}`);
  }
  async patch(url: string) {
    return this.answer(`PATCH ${url}`);
  }
  async delete(url: string) {
    return this.answer(`DELETE ${url}`);
  }
  async head(url: string) {
    return this.answer(`HEAD ${url}`);
  }
  async fetch(url: string, options?: { method?: string }) {
    return this.answer(`${options?.method?.toUpperCase() ?? "GET"} ${url}`);
  }
  async dispose() {
    this.disposed = true;
  }
}

test.describe("rate-limit helpers: the request fixture", () => {
  test("every send of the wrapped request waits out a 429", async () => {
    const { waits, sleep } = recordingSleep();
    const fake = new FakeRequest();
    const request = withRateLimitRetry(fake, { sleep });

    const statuses = [
      (await request.get("/api/user/profile")).status(),
      (await request.post("/api/organizations")).status(),
      (await request.put("/api/user/settings")).status(),
      (await request.patch("/api/user/applications/1")).status(),
      (await request.delete("/api/user/favorites")).status(),
      (await request.head("/api/user/usage")).status(),
      (await request.fetch("/api/user/alerts", { method: "post" })).status(),
    ];

    expect(statuses).toEqual([200, 200, 200, 200, 200, 200, 200]);
    expect(fake.sent).toEqual([
      "GET /api/user/profile",
      "GET /api/user/profile",
      "POST /api/organizations",
      "POST /api/organizations",
      "PUT /api/user/settings",
      "PUT /api/user/settings",
      "PATCH /api/user/applications/1",
      "PATCH /api/user/applications/1",
      "DELETE /api/user/favorites",
      "DELETE /api/user/favorites",
      "HEAD /api/user/usage",
      "HEAD /api/user/usage",
      "POST /api/user/alerts",
      "POST /api/user/alerts",
    ]);
    expect(waits).toEqual(Array(7).fill(2_000 + RATE_LIMIT_MARGIN_MS));
    // The wait says which request got the 429.
    expect(test.info().annotations.map((a) => a.description)).toContain(
      "429 from POST /api/organizations; waited 7 s",
    );
  });

  test("everything else is the request's own", async () => {
    const fake = new FakeRequest();
    const request = withRateLimitRetry(fake);

    await request.dispose();

    expect(fake.disposed).toBe(true);
    expect(request.sent).toBe(fake.sent);
  });
});

rateLimitTest(
  "a test that uses the helpers' request fixture gets one wait more on its timeout",
  async ({ request }) => {
    expect(typeof request.get).toBe("function");
    expect(rateLimitTest.info().timeout).toBe(DEFAULT_TEST_TIMEOUT_MS + RATE_LIMIT_WAIT_MS);
  },
);

type PageResponse = Parameters<Parameters<RateLimitPage["on"]>[1]>[0];

/** A page that records where it went and lets a flow fire `response` events. */
function fakePage() {
  const listeners = new Set<(res: PageResponse) => void>();
  const visited: string[] = [];
  const page: RateLimitPage = {
    on: (_event, listener) => {
      listeners.add(listener);
    },
    off: (_event, listener) => {
      listeners.delete(listener);
    },
    goto: async (url) => {
      visited.push(url);
      return null;
    },
  };
  /** Fires a response; a 429 says Retry-After: 1, as the limiter does when one slot frees soon. */
  const respond = (method: string, url: string, status: number) => {
    const res = {
      status: () => status,
      url: () => url,
      request: () => ({ method: () => method }),
      headers: (): Record<string, string> => (status === 429 ? { "retry-after": "1" } : {}),
    };
    for (const listener of listeners) listener(res);
  };
  return { page, listeners, visited, respond };
}

test.describe("rate-limit helpers: browser flows", () => {
  test("a flow that failed after the page's own API call got a 429 runs once more after a whole window", async () => {
    // The dashboard's profile check got the 429 and the page showed the onboarding wizard (#223's
    // CI). Retry-After (1 s here) frees one slot and a page load needs about 8, so the retry waits
    // until every earlier request has left the window, on a blank page that spends nothing.
    const { waits, sleep } = recordingSleep();
    const { page, listeners, visited, respond } = fakePage();
    let runs = 0;

    await retryOnceAfterRateLimit(
      page,
      async () => {
        runs++;
        if (runs === 1) {
          respond("GET", "http://localhost:8443/api/user/profile", 429);
          throw new Error("shows the onboarding wizard");
        }
      },
      { sleep },
    );

    expect(runs).toBe(2);
    expect(visited).toEqual(["about:blank"]);
    expect(waits).toEqual([RATE_LIMIT_WAIT_MS]);
    expect(listeners.size).toBe(0);
  });

  test("a flow that failed with no 429 from the API behind it throws at once", async () => {
    const { waits, sleep } = recordingSleep();
    const { page, listeners, visited, respond } = fakePage();
    let runs = 0;

    await expect(
      retryOnceAfterRateLimit(
        page,
        async () => {
          runs++;
          respond("GET", "http://localhost:8443/api/referrals", 500);
          respond("GET", "http://localhost:8443/_next/static/chunk.js", 429);
          throw new Error("the invite link never showed");
        },
        { sleep },
      ),
    ).rejects.toThrow("the invite link never showed");

    expect(runs).toBe(1);
    expect(visited).toEqual([]);
    expect(waits).toEqual([]);
    expect(listeners.size).toBe(0);
  });

  test("a flow that passes runs once and waits for nothing", async () => {
    const { waits, sleep } = recordingSleep();
    const { page, listeners, visited, respond } = fakePage();
    let runs = 0;

    await retryOnceAfterRateLimit(
      page,
      async () => {
        runs++;
        // A 429 the flow got past (a sidebar count) is no reason to run it again.
        respond("GET", "http://localhost:8443/api/user/alerts", 429);
      },
      { sleep },
    );

    expect(runs).toBe(1);
    expect(visited).toEqual([]);
    expect(waits).toEqual([]);
    expect(listeners.size).toBe(0);
  });

  test("a second failure is thrown", async () => {
    const { waits, sleep } = recordingSleep();
    const { page, respond } = fakePage();
    let runs = 0;

    await expect(
      retryOnceAfterRateLimit(
        page,
        async () => {
          runs++;
          respond("POST", "http://localhost:8443/api/referrals/invite", 429);
          throw new Error(`run ${runs} failed`);
        },
        { sleep },
      ),
    ).rejects.toThrow("run 2 failed");

    expect(runs).toBe(2);
    expect(waits).toEqual([RATE_LIMIT_WAIT_MS]);
  });
});

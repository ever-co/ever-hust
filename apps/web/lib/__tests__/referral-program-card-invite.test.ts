/**
 * Invite a Friend made a referral link for the friend's email and never showed
 * it (T-3006). POST /api/referrals/invite stores a new code for that address
 * and answers 201 { referralCode, referralLink, email }; it sends no email.
 * The card dropped that body and toasted "Referral invite created for ...", so
 * the friend never got the link while the user thought they had been invited.
 * The card now shows the returned link with Copy and Share buttons.
 *
 * Jest runs in Node here (no DOM), so the card is rendered to static markup,
 * and a server render never renders again after a state change. To follow a
 * submit through to what the card shows next, React.useState keeps its values
 * between renders by call order, as React does for a mounted component:
 * render, type the email, press Invite, let the mutation settle, render again.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

type Props = Record<string, unknown> & { children?: unknown };

// Every Button's and Input's props, so a test can type and click.
const mockButtons: Props[] = [];
const mockInputs: Props[] = [];
jest.mock("@ever-hust/ui/button", () => {
  const { createElement: h } =
    jest.requireActual<typeof import("react")>("react");
  return {
    Button: (props: Props) => {
      mockButtons.push(props);
      const rest: Props = { ...props };
      for (const key of ["asChild", "variant", "size", "children"])
        delete rest[key];
      return h("button", rest, props.children as never);
    },
  };
});
jest.mock("@ever-hust/ui/input", () => {
  const { createElement: h } =
    jest.requireActual<typeof import("react")>("react");
  return {
    Input: (props: Props) => {
      mockInputs.push(props);
      return h("input", props);
    },
  };
});
jest.mock("sonner", () => ({
  toast: { success: jest.fn(), error: jest.fn() },
}));
// lucide-react's CJS build can't be require()d by this CJS Jest.
jest.mock("lucide-react", () => {
  const icon = () => null;
  return {
    Gift: icon,
    Copy: icon,
    Check: icon,
    Share2: icon,
    Loader2: icon,
    Users: icon,
    Coins: icon,
    Send: icon,
  };
});

import { toast } from "sonner";
import { ReferralProgramCard } from "@/components/settings/referral-program-card";

const ORIGIN = "https://app.hust.so";
const REFERRALS = {
  referralCode: "MINE01",
  referrals: [],
  credits: { balance: 0, totalEarned: 0, totalSpent: 0 },
};
// What POST /api/referrals/invite answers (route.ts): a new code per invite.
const INVITE = {
  referralCode: "FRIEND42",
  referralLink: `${ORIGIN}/login?mode=signup&ref=FRIEND42`,
  email: "friend@example.com",
};
const INVITE_LINK_VALUE =
  'value="https://app.hust.so/login?mode=signup&amp;ref=FRIEND42"';

const ReactModule = jest.requireActual<typeof import("react")>("react");
let slots: unknown[] = [];
let cursor = 0;

let client: QueryClient;
let fetchMock: jest.Mock;
let inviteResponse: { status: number; body: unknown };
let writeText: jest.Mock;
let share: jest.Mock;
const realFetch = global.fetch;
const realNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
const g = globalThis as { window?: unknown };

function render(): string {
  cursor = 0;
  mockButtons.length = 0;
  mockInputs.length = 0;
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client },
      createElement(ReferralProgramCard),
    ),
  );
}

function textOf(node: unknown): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  return "";
}

/** The button a user would find by this accessible name (label or text). */
function button(name: string): Props | undefined {
  return mockButtons.find(
    (p) => p["aria-label"] === name || textOf(p.children).trim() === name,
  );
}

function input(name: string): Props | undefined {
  return mockInputs.find((p) => p["aria-label"] === name);
}

/** Lets a mutation started by a click reach its mutationFn and settle. */
async function flush(): Promise<void> {
  for (let i = 0; i < 5; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

/** Types the friend's email, presses Invite and returns the card that follows. */
async function inviteFriend(email: string): Promise<string> {
  render();
  (input("Friend's email address")!.onChange as (e: unknown) => void)({
    target: { value: email },
  });
  render();
  (button("Invite")!.onClick as () => void)();
  await flush();
  return render();
}

beforeAll(() => {
  jest.spyOn(ReactModule, "useState").mockImplementation(((init: unknown) => {
    const i = cursor++;
    if (!(i in slots)) {
      slots[i] = typeof init === "function" ? (init as () => unknown)() : init;
    }
    const set = (next: unknown) => {
      slots[i] =
        typeof next === "function"
          ? (next as (prev: unknown) => unknown)(slots[i])
          : next;
    };
    return [slots[i], set];
  }) as typeof ReactModule.useState);
});

afterAll(() => {
  jest.restoreAllMocks();
});

beforeEach(() => {
  slots = [];
  jest.mocked(toast.success).mockClear();
  jest.mocked(toast.error).mockClear();
  // The card builds its own link from window.location.origin in the browser.
  g.window = { location: { origin: ORIGIN } };
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(["referrals"], REFERRALS);
  inviteResponse = { status: 201, body: INVITE };
  fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/referrals/invite" && init?.method === "POST") {
      return {
        ok: inviteResponse.status < 300,
        status: inviteResponse.status,
        json: async () => inviteResponse.body,
      };
    }
    return { ok: true, status: 200, json: async () => REFERRALS };
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  writeText = jest.fn(async () => undefined);
  share = jest.fn(async () => undefined);
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { clipboard: { writeText }, share },
  });
});

afterEach(() => {
  client.clear();
  global.fetch = realFetch;
  delete g.window;
  if (realNavigator)
    Object.defineProperty(globalThis, "navigator", realNavigator);
});

describe("ReferralProgramCard: Invite a Friend", () => {
  it("shows the link the invite returned, with copy and share buttons", async () => {
    expect(render()).not.toContain("FRIEND42");
    expect(button("Copy invite link")).toBeUndefined();

    const html = await inviteFriend(INVITE.email);

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/referrals/invite",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ email: INVITE.email }),
      }),
    );
    expect(html).toContain(INVITE_LINK_VALUE);
    expect(input(`Invite link for ${INVITE.email}`)?.value).toBe(
      INVITE.referralLink,
    );
    expect(button("Copy invite link")).toBeDefined();
    expect(button("Share invite link")).toBeDefined();
    // The user's own link keeps its own buttons.
    expect(input("Referral link")?.value).toBe(
      `${ORIGIN}/login?mode=signup&ref=MINE01`,
    );
    expect(button("Copy referral link")).toBeDefined();
  });

  it("Copy puts the invite link on the clipboard", async () => {
    await inviteFriend(INVITE.email);

    // The check mark goes back to the copy icon after 2 s.
    jest.useFakeTimers();
    try {
      await (button("Copy invite link")!.onClick as () => Promise<void>)();
      expect(writeText).toHaveBeenCalledTimes(1);
      expect(writeText).toHaveBeenCalledWith(INVITE.referralLink);

      // Only the invite link's button shows it was copied.
      render();
      expect(button("Copied")).toBeDefined();
      expect(button("Copy invite link")).toBeUndefined();
      expect(button("Copy referral link")).toBeDefined();
    } finally {
      jest.runOnlyPendingTimers();
      jest.useRealTimers();
    }
  });

  it("Share hands the invite link to the share sheet", async () => {
    await inviteFriend(INVITE.email);

    await (button("Share invite link")!.onClick as () => Promise<void>)();

    expect(share).toHaveBeenCalledTimes(1);
    expect(share).toHaveBeenCalledWith(
      expect.objectContaining({ url: INVITE.referralLink }),
    );
  });

  it("the toast says the link is ready to share, not that an invite was sent", async () => {
    await inviteFriend(INVITE.email);

    expect(toast.success).toHaveBeenCalledTimes(1);
    const message = String(jest.mocked(toast.success).mock.calls[0]![0]);
    expect(message).toMatch(/ready to share/i);
    expect(message).toContain(INVITE.email);
    expect(message).not.toMatch(/\b(sent|created)\b/i);
  });

  it("a failed invite shows no link and says why", async () => {
    inviteResponse = { status: 400, body: { error: "Invalid email" } };

    const html = await inviteFriend(INVITE.email);

    expect(toast.error).toHaveBeenCalledWith("Invalid email");
    expect(toast.success).not.toHaveBeenCalled();
    expect(html).not.toContain("FRIEND42");
    expect(button("Copy invite link")).toBeUndefined();
  });
});

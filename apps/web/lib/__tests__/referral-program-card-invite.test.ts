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
import { APP_NAME } from "@ever-hust/utils";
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

/**
 * T-3017: the invite link lived only in the card's state after the POST, so once
 * the user reloaded or left the page the invite showed as Pending with no link,
 * and the only way out was a second invite for the same email. GET
 * /api/referrals now returns the code of each pending invite on its row, and
 * the referral list shows that invite's link with Copy and Share.
 */
describe("ReferralProgramCard: pending invites from GET /api/referrals", () => {
  const PAL_LINK = `${ORIGIN}/login?mode=signup&ref=PAL777`;
  // What GET /api/referrals answers (route.ts): only pending invite rows carry a code.
  const WITH_INVITES = {
    referralCode: "MINE01",
    referrals: [
      {
        id: 1,
        referredEmail: null,
        status: "pending",
        referralCode: null,
        creditAmount: 0,
        createdAt: "2026-11-28T10:00:00.000Z",
        completedAt: null,
      },
      {
        id: 2,
        referredEmail: "pal@example.com",
        status: "pending",
        referralCode: "PAL777",
        creditAmount: 0,
        createdAt: "2026-11-29T10:00:00.000Z",
        completedAt: null,
      },
      {
        id: 3,
        referredEmail: "done@example.com",
        status: "credited",
        referralCode: null,
        creditAmount: 50,
        createdAt: "2026-11-27T10:00:00.000Z",
        completedAt: "2026-11-30T10:00:00.000Z",
      },
    ],
    credits: { balance: 50, totalEarned: 50, totalSpent: 0 },
  };

  beforeEach(() => {
    client.setQueryData(["referrals"], WITH_INVITES);
  });

  it("shows a pending invite's link with copy and share buttons on a fresh render", () => {
    const html = render();

    expect(html).toContain("https://app.hust.so/login?mode=signup&amp;ref=PAL777");
    expect(button("Copy link for pal@example.com")).toBeDefined();
    expect(button("Share link for pal@example.com")).toBeDefined();
    // Nothing came from the invite form: the link is the one GET returned.
    expect(input("Invite link for pal@example.com")).toBeUndefined();
    // A credited invite has no link to pass on.
    expect(button("Copy link for done@example.com")).toBeUndefined();
    expect(button("Share link for done@example.com")).toBeUndefined();
  });

  it("Copy puts that invite's link on the clipboard", async () => {
    render();

    jest.useFakeTimers();
    try {
      await (button("Copy link for pal@example.com")!.onClick as () => Promise<void>)();
      expect(writeText).toHaveBeenCalledTimes(1);
      expect(writeText).toHaveBeenCalledWith(PAL_LINK);
    } finally {
      jest.runOnlyPendingTimers();
      jest.useRealTimers();
    }
  });

  it("Share hands that invite's link to the share sheet", async () => {
    render();

    await (button("Share link for pal@example.com")!.onClick as () => Promise<void>)();

    expect(share).toHaveBeenCalledTimes(1);
    expect(share).toHaveBeenCalledWith(expect.objectContaining({ url: PAL_LINK }));
  });
});

/**
 * T-3016: the share sheet told the friend "Sign up with my referral link and we
 * both earn credits", but POST /api/referrals/redeem credits only the referrer
 * (`referral.referrerId`); the friend gets nothing. The stats line also counted
 * the links the user created as "invites sent", although
 * POST /api/referrals/invite stores a row and returns the link without sending
 * anything.
 */
describe("ReferralProgramCard: share text and invite count promise only what happens", () => {
  /** The card's text as a reader sees it (no tags, no React text separators). */
  function visibleText(html: string): string {
    return html
      .replace(/<!-- -->/g, "")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ");
  }

  function invite(id: number, email: string, status: string) {
    return {
      id,
      referredEmail: email,
      status,
      referralCode: status === "pending" ? `CODE${id}` : null,
      creditAmount: status === "credited" ? 50 : 0,
      createdAt: "2026-11-29T10:00:00.000Z",
      completedAt: status === "credited" ? "2026-11-30T10:00:00.000Z" : null,
    };
  }

  function sharedText(): string {
    expect(share).toHaveBeenCalledTimes(1);
    const data = share.mock.calls[0]![0] as { text?: unknown };
    return String(data.text);
  }

  it("the share text for the user's own link promises the friend no credits", async () => {
    render();

    await (button("Share referral link")!.onClick as () => Promise<void>)();

    const text = sharedText();
    expect(text).toContain(`Check out ${APP_NAME}`);
    expect(text).toMatch(/sign up with my referral link/i);
    expect(text).not.toMatch(/\b(both|earn|earns|credits?)\b/i);
  });

  it("the share text for an invite link promises the friend no credits", async () => {
    await inviteFriend(INVITE.email);

    await (button("Share invite link")!.onClick as () => Promise<void>)();

    expect(share).toHaveBeenCalledWith(
      expect.objectContaining({ url: INVITE.referralLink }),
    );
    expect(sharedText()).not.toMatch(/\b(both|earn|earns|credits?)\b/i);
  });

  it("counts invite links created, never invites sent", () => {
    client.setQueryData(["referrals"], {
      ...REFERRALS,
      referrals: [
        invite(2, "pal@example.com", "pending"),
        invite(3, "done@example.com", "credited"),
      ],
    });

    const text = visibleText(render());

    expect(text).toContain("2 invite links created");
    expect(text).not.toMatch(/\bsent\b/i);
  });

  it("says link, not links, for one invite, and counts zero as plural", () => {
    client.setQueryData(["referrals"], {
      ...REFERRALS,
      referrals: [invite(2, "pal@example.com", "pending")],
    });
    expect(visibleText(render())).toContain("1 invite link created");

    client.setQueryData(["referrals"], REFERRALS);
    const none = visibleText(render());
    expect(none).toContain("0 invite links created");
    expect(none).not.toMatch(/\bsent\b/i);
  });
});

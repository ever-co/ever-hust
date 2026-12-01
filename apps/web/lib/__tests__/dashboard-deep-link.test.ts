/**
 * /dashboard?m=<text> used to call setInitialPrompt(m, true) for everyone, so
 * the chat sent the text 400 ms after load as the signed-in user's own message,
 * without a click. Any outside page or email could link a real user there and
 * have the model change their preferences, create alerts or move application
 * stages, and spend their daily quota (T-2973). The page now waits for the
 * session and auto-sends only for an anonymous guest who came through /try
 * (trial=1); anyone else gets the text pre-filled and presses Send.
 *
 * renderToStaticMarkup does not run effects, so useEffect is swapped for one
 * that runs the effect during render. The page's other effects only call the
 * stubs below.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

jest.mock("react", () => {
  const actual = jest.requireActual<typeof import("react")>("react");
  return {
    ...actual,
    useEffect: (effect: () => void) => {
      effect();
    },
  };
});

let mockSearch = "";
const mockPush = jest.fn();
jest.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(mockSearch),
  useRouter: () => ({ push: mockPush }),
}));
jest.mock("next/dynamic", () => ({
  __esModule: true,
  default: () => () => null,
}));

type MockSession = {
  data: { user: { id: string; isAnonymous?: boolean } } | null;
  isPending: boolean;
};
let mockSession: MockSession = { data: null, isPending: false };
jest.mock("@ever-hust/auth/client", () => ({
  useSession: () => mockSession,
}));

const mockSetInitialPrompt = jest.fn();
jest.mock("@/components/chat/chat-context", () => ({
  useChatContext: () => ({
    setOnToolResult: jest.fn(),
    setOnCoverLetter: jest.fn(),
    setInitialPrompt: mockSetInitialPrompt,
  }),
}));
jest.mock("@/hooks/use-canvas-sync", () => ({
  useCanvasSync: () => ({
    showDashboard: true,
    jobs: [],
    favoritedJobIds: new Set<number>(),
    handleToolResult: jest.fn(),
    setFavorites: jest.fn(),
    addRealtimeJob: jest.fn(),
  }),
}));
jest.mock("@/hooks/use-favorites", () => ({
  useFavorites: () => ({ favoritedJobIds: new Set<number>() }),
}));
jest.mock("@/hooks/use-hidden-jobs", () => ({
  useHiddenJobs: () => ({
    hiddenJobIds: new Set<number>(),
    hideJob: jest.fn(),
  }),
}));
jest.mock("@/hooks/use-realtime-jobs", () => ({
  useRealtimeJobs: () => undefined,
}));
jest.mock("@/hooks/use-keyboard-shortcuts", () => ({
  useKeyboardShortcuts: () => undefined,
  getChatShortcuts: () => [],
}));
jest.mock("@/components/canvas/jobs-canvas", () => ({
  JobsCanvas: () => null,
}));
jest.mock("@/components/canvas/dashboard-canvas", () => ({
  DashboardCanvas: () => null,
}));
jest.mock("sonner", () => ({
  toast: { success: jest.fn(), error: jest.fn() },
}));

import DashboardPage from "@/app/(dashboard)/dashboard/page";

const realUser = {
  data: { user: { id: "u1", isAnonymous: false } },
  isPending: false,
};
const guest = {
  data: { user: { id: "g1", isAnonymous: true } },
  isPending: false,
};

function renderDashboard(search: string, session: MockSession) {
  mockSearch = search;
  mockSession = session;
  renderToStaticMarkup(createElement(DashboardPage));
}

describe("DashboardPage ?m= deep link", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    mockSetInitialPrompt.mockReset();
    mockPush.mockReset();
    global.fetch = jest.fn(() => {
      throw new Error("unexpected fetch");
    }) as unknown as typeof fetch;
  });

  afterAll(() => {
    global.fetch = originalFetch;
  });

  it("only pre-fills the text for a signed-in user", () => {
    renderDashboard("m=hi", realUser);
    expect(mockSetInitialPrompt).toHaveBeenCalledTimes(1);
    expect(mockSetInitialPrompt).toHaveBeenCalledWith("hi", false);
  });

  it("only pre-fills the text for a signed-in user even with trial=1", () => {
    renderDashboard("m=hi&trial=1", realUser);
    expect(mockSetInitialPrompt).toHaveBeenCalledTimes(1);
    expect(mockSetInitialPrompt).toHaveBeenCalledWith("hi", false);
  });

  it("auto-sends for an anonymous guest who came through /try", () => {
    renderDashboard("m=hi&trial=1", guest);
    expect(mockSetInitialPrompt).toHaveBeenCalledTimes(1);
    expect(mockSetInitialPrompt).toHaveBeenCalledWith("hi", true);
  });

  it("only pre-fills the text for an anonymous guest without trial=1", () => {
    renderDashboard("m=hi", guest);
    expect(mockSetInitialPrompt).toHaveBeenCalledTimes(1);
    expect(mockSetInitialPrompt).toHaveBeenCalledWith("hi", false);
  });

  it("only pre-fills the text when there is no session", () => {
    renderDashboard("m=hi&trial=1", { data: null, isPending: false });
    expect(mockSetInitialPrompt).toHaveBeenCalledTimes(1);
    expect(mockSetInitialPrompt).toHaveBeenCalledWith("hi", false);
  });

  it("waits while the session is still loading", () => {
    renderDashboard("m=hi&trial=1", { data: null, isPending: true });
    expect(mockSetInitialPrompt).not.toHaveBeenCalled();
  });

  it("lets ?m= win over ?job= while the session loads, as before", () => {
    renderDashboard("m=hi&job=7", { data: null, isPending: true });
    expect(global.fetch).not.toHaveBeenCalled();
    expect(mockSetInitialPrompt).not.toHaveBeenCalled();

    renderDashboard("m=hi&job=7", realUser);
    expect(global.fetch).not.toHaveBeenCalled();
    expect(mockSetInitialPrompt).toHaveBeenCalledTimes(1);
    expect(mockSetInitialPrompt).toHaveBeenCalledWith("hi", false);
  });

  it("leaves the ?job= deep link as it was: it still sends its fixed template", async () => {
    global.fetch = jest.fn(async () => ({
      ok: true,
      json: async () => ({
        job: { title: "Platform Engineer", companyName: "Acme" },
      }),
    })) as unknown as typeof fetch;

    renderDashboard("job=7", realUser);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(global.fetch).toHaveBeenCalledWith("/api/jobs/7", expect.anything());
    expect(mockSetInitialPrompt).toHaveBeenCalledTimes(1);
    expect(mockSetInitialPrompt).toHaveBeenCalledWith(
      expect.stringContaining("job with ID 7"),
      true,
    );
    expect(mockPush).toHaveBeenCalledWith("/jobs/7");
  });
});

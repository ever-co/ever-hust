import {
  getOrchestratorPrompt,
  getPrompt,
  GROUNDING_PROMPT_NOTE,
  withGroundingRule,
} from "./prompts";
import { PAYMENTS_OFF_PROMPT_NOTE } from "./payments";

const PAYMENTS_FLAG = "NEXT_PUBLIC_HUST_PAYMENTS_ENABLED";

beforeEach(() => {
  // Ensure Langfuse is not configured (uses fallback)
  delete process.env.LANGFUSE_PUBLIC_KEY;
  delete process.env.LANGFUSE_SECRET_KEY;
});

describe("getOrchestratorPrompt", () => {
  it("should return a fallback prompt when Langfuse is not configured", async () => {
    const result = await getOrchestratorPrompt();

    expect(result.text).toBeDefined();
    expect(typeof result.text).toBe("string");
    expect(result.text.length).toBeGreaterThan(100);
    expect(result.langfusePrompt).toBeUndefined();
  });

  it("should contain key sections in the default prompt", async () => {
    const result = await getOrchestratorPrompt();

    // Check for essential prompt sections
    expect(result.text).toContain("Hust AI");
    expect(result.text).toContain("searchJobs");
    expect(result.text).toContain("Onboarding Flow");
    expect(result.text).toContain("Behavior Guidelines");
    expect(result.text).toContain("Cover Letters");
    expect(result.text).toContain("Job Applications");
    expect(result.text).toContain("Job Alerts");
    expect(result.text).toContain("Interview Prep");
  });

  it("should mention all tools in the default prompt", async () => {
    const result = await getOrchestratorPrompt();

    const tools = [
      "searchJobs",
      "updateFilters",
      "favoriteJob",
      "getJobDetails",
      "getUserProfile",
      "savePreferences",
      "generateCoverLetter",
      "createAlert",
      "applyJob",
      "interviewPrep",
      "submitAnswers",
    ];

    for (const tool of tools) {
      expect(result.text).toContain(tool);
    }
  });
});

// T-3015: when platform credits ran out, the free fallback model skipped searchJobs and listed
// 50 made-up roles with companies and salary ranges as if a search had run.
describe("the grounding rule (never invent results)", () => {
  async function withPaymentsFlag<T>(
    value: string | undefined,
    fn: () => Promise<T>,
  ): Promise<T> {
    const previous = process.env[PAYMENTS_FLAG];
    if (value === undefined) delete process.env[PAYMENTS_FLAG];
    else process.env[PAYMENTS_FLAG] = value;
    try {
      return await fn();
    } finally {
      if (previous === undefined) delete process.env[PAYMENTS_FLAG];
      else process.env[PAYMENTS_FLAG] = previous;
    }
  }

  describe("withGroundingRule", () => {
    it("appends the rule after the prompt and keeps the prompt unchanged", () => {
      const prompt = "You are a job search assistant.";
      const text = withGroundingRule(prompt);

      expect(text.startsWith(`${prompt}\n\n`)).toBe(true);
      expect(text.endsWith(GROUNDING_PROMPT_NOTE)).toBe(true);
    });

    it("forbids naming jobs, companies, salaries or counts no tool returned", () => {
      expect(GROUNDING_PROMPT_NOTE).toMatch(
        /never name a job, company, salary or result count that did not come from a tool result in this conversation/i,
      );
    });

    it("forbids claiming a search ran unless searchJobs was called", () => {
      expect(GROUNDING_PROMPT_NOTE).toMatch(
        /never say a search ran.*unless you called searchJobs/i,
      );
    });

    it("tells the model to say so when it cannot call a tool", () => {
      expect(GROUNDING_PROMPT_NOTE).toMatch(
        /if you cannot call a tool.*say so/i,
      );
    });

    it("does not force a tool call on normal chat", () => {
      expect(GROUNDING_PROMPT_NOTE).toMatch(/needs no tool call/i);
      expect(GROUNDING_PROMPT_NOTE).not.toMatch(
        /always call a tool|every (turn|answer|reply) must call/i,
      );
    });

    it("adds the rule once, even to a prompt that already carries it", () => {
      const once = withGroundingRule("prompt");
      expect(withGroundingRule(once)).toBe(once);
    });
  });

  it.each([
    ["off", undefined],
    ["on", "true"],
  ])(
    "is in the default orchestrator prompt with payments %s",
    async (_label, flag) => {
      const { text } = await withPaymentsFlag(flag, () =>
        getOrchestratorPrompt(),
      );
      // Last, so it follows every section a stored prompt may add.
      expect(text.endsWith(GROUNDING_PROMPT_NOTE)).toBe(true);
    },
  );

  it("keeps the payments note when payments are off", async () => {
    const { text } = await withPaymentsFlag(undefined, () =>
      getOrchestratorPrompt(),
    );
    expect(text).toContain(PAYMENTS_OFF_PROMPT_NOTE);
    expect(text).toContain(GROUNDING_PROMPT_NOTE);
  });

  it("is one of the Behavior Guidelines of the default prompt", async () => {
    const { text } = await getOrchestratorPrompt();
    const start = text.indexOf("## Behavior Guidelines");
    expect(start).toBeGreaterThan(-1);
    const end = text.indexOf("\n## ", start + 1);
    const guidelines = text.slice(start, end);

    expect(guidelines).toMatch(/never invent results/i);
    expect(guidelines).toMatch(
      /only name jobs, companies, salaries and result counts that a tool returned/i,
    );
    expect(guidelines).toMatch(
      /never say a search ran unless you called searchJobs/i,
    );
    expect(guidelines).toMatch(/if you cannot call a tool, say so/i);
  });

  describe("with a prompt stored in Langfuse", () => {
    // The production prompt comes from the prompt store, not DEFAULT_ORCHESTRATOR_PROMPT, so the
    // rule must be added in code. A fresh module copy per test keeps the cached client out of
    // the fallback tests above.
    const STORED_PROMPT =
      "You are the stored orchestrator prompt. Always call searchJobs.";

    function loadPromptsWithLangfuse(
      get: () => Promise<unknown>,
    ): typeof import("./prompts") {
      let mod: typeof import("./prompts") | undefined;
      jest.isolateModules(() => {
        jest.doMock("@langfuse/client", () => ({
          LangfuseClient: class {
            prompt = { get };
          },
        }));
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        mod = require("./prompts");
      });
      jest.dontMock("@langfuse/client");
      return mod!;
    }

    beforeEach(() => {
      process.env.LANGFUSE_PUBLIC_KEY = "pk-test";
      process.env.LANGFUSE_SECRET_KEY = "sk-test";
    });

    it("adds the rule to the stored prompt", async () => {
      const prompts = loadPromptsWithLangfuse(async () => ({
        compile: () => STORED_PROMPT,
        toJSON: () => '{"name":"orchestrator-system"}',
      }));

      const { text, langfusePrompt } = await withPaymentsFlag("true", () =>
        prompts.getOrchestratorPrompt(),
      );

      expect(langfusePrompt).toBe('{"name":"orchestrator-system"}');
      expect(text).toBe(`${STORED_PROMPT}\n\n${prompts.GROUNDING_PROMPT_NOTE}`);
    });

    it("adds the rule when the stored prompt cannot be fetched", async () => {
      const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
      try {
        const prompts = loadPromptsWithLangfuse(async () => {
          throw new Error("langfuse down");
        });

        const { text } = await prompts.getOrchestratorPrompt();

        expect(text.endsWith(prompts.GROUNDING_PROMPT_NOTE)).toBe(true);
      } finally {
        warn.mockRestore();
      }
    });
  });
});

describe("getPrompt", () => {
  it("should return fallback when Langfuse is not configured", async () => {
    const fallback = "This is a fallback prompt";
    const result = await getPrompt("test-prompt", fallback);

    expect(result.text).toBe(fallback);
    expect(result.langfusePrompt).toBeUndefined();
  });

  it("should return the exact fallback text", async () => {
    const fallback = "Hello {{name}}, welcome!";
    const result = await getPrompt("greeting", fallback);

    expect(result.text).toBe(fallback);
  });

  it("should handle empty fallback", async () => {
    const result = await getPrompt("empty", "");
    expect(result.text).toBe("");
  });

  it("should handle multiline fallback", async () => {
    const fallback = `Line 1
Line 2
Line 3`;
    const result = await getPrompt("multiline", fallback);
    expect(result.text).toBe(fallback);
    expect(result.text.split("\n")).toHaveLength(3);
  });
});

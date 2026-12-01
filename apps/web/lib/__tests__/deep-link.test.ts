/**
 * The /dashboard?m= deep link auto-sends its text only for an anonymous trial
 * guest who came through /try (which adds trial=1). For anyone else the text
 * is only pre-filled, so an outside page or email cannot send a chat message
 * as a signed-in user (T-2973).
 */
import { shouldAutoSendDeepLink } from "../deep-link";

describe("shouldAutoSendDeepLink", () => {
  it("auto-sends for an anonymous guest with trial=1", () => {
    expect(shouldAutoSendDeepLink({ trial: "1", isAnonymous: true })).toBe(
      true,
    );
  });

  it("never auto-sends for a real user, with or without trial=1", () => {
    expect(shouldAutoSendDeepLink({ trial: "1", isAnonymous: false })).toBe(
      false,
    );
    expect(shouldAutoSendDeepLink({ trial: null, isAnonymous: false })).toBe(
      false,
    );
  });

  it("does not auto-send for an anonymous guest without trial=1", () => {
    expect(shouldAutoSendDeepLink({ trial: null, isAnonymous: true })).toBe(
      false,
    );
    expect(
      shouldAutoSendDeepLink({ trial: undefined, isAnonymous: true }),
    ).toBe(false);
    expect(shouldAutoSendDeepLink({ trial: "", isAnonymous: true })).toBe(
      false,
    );
    expect(shouldAutoSendDeepLink({ trial: "0", isAnonymous: true })).toBe(
      false,
    );
    expect(shouldAutoSendDeepLink({ trial: "true", isAnonymous: true })).toBe(
      false,
    );
  });

  it("does not auto-send when the session is unknown or signed out", () => {
    expect(shouldAutoSendDeepLink({ trial: "1", isAnonymous: undefined })).toBe(
      false,
    );
    expect(shouldAutoSendDeepLink({ trial: "1", isAnonymous: null })).toBe(
      false,
    );
  });
});

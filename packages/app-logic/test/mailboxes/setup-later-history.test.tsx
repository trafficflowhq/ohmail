/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useSetupResume } from "../../src/doors/setup-resume.js";

/**
 * `/?setup=later`: a browser that refuses to tidy the URL must not break the first load. The tab mark
 * still lands and no resume is offered, whether the cleanup succeeded or threw.
 */

const place = "/?setup=later&mode=web#/ohbox";

function renderLater(resume: () => void): void {
  renderHook(() =>
    useSetupResume(
      { setupHref: "/join", resume, oauthPending: () => false },
      { mailboxes: [], consentAnswered: true, onboardingCompletedAt: null },
    ),
  );
}

beforeEach(() => {
  window.sessionStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

it("a refused URL cleanup keeps the deferred setup: the URL stays, the mark lands, no resume", () => {
  window.history.replaceState({ step: 2 }, "", place);
  const resume = vi.fn();
  vi.spyOn(window.history, "replaceState").mockImplementation(() => {
    throw new DOMException("blocked", "SecurityError");
  });
  renderLater(resume);
  /* The render completed even though the cleanup threw inside the effect. */
  expect(window.location.search).toBe("?setup=later&mode=web");
  expect(window.location.hash).toBe("#/ohbox");
  expect(window.sessionStorage.getItem("ohmail.setup.offered")).toBe("1");
  expect(resume).not.toHaveBeenCalled();
});

it("with real history the same load keeps the state, drops only the flag, and never resumes", () => {
  window.history.replaceState({ step: 2 }, "", place);
  const resume = vi.fn();
  renderLater(resume);
  expect(window.history.state).toEqual({ step: 2 });
  expect(`${window.location.pathname}${window.location.search}${window.location.hash}`).toBe(
    "/?mode=web#/ohbox",
  );
  expect(window.sessionStorage.getItem("ohmail.setup.offered")).toBe("1");
  expect(resume).not.toHaveBeenCalled();
});

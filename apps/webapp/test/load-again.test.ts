/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";
import messages from "../messages/en.json";
import page from "../app/(product)/mailbox/page";
import { loadAgain } from "../app/load-again";

/**
 * A file the network broke off on the way is asked for again instead of ending the page:
 * the waits, the offline hold, and the one failure that ends the asking. The mailbox
 * entry's own shell is the last case.
 */
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const shell = vi.hoisted(() => ({ failures: 1, loads: 0 }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({
    "x-ohmail-first-page": "now",
    "x-ohmail-first-page-owner": "reader",
    "sec-fetch-site": "same-origin",
    "sec-fetch-mode": "navigate",
    "sec-fetch-dest": "document",
  }),
}));
vi.mock("next-intl/server", () => ({ getTranslations: vi.fn() }));
vi.mock("../app/(product)/mailbox/CloudShell", async () => {
  const { createElement } = await import("react");
  shell.loads += 1;
  if (shell.failures > 0) {
    shell.failures -= 1;
    throw new Error("Loading chunk failed");
  }
  return { CloudShell: () => createElement("main", null, "the mailbox stands") };
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  shell.failures = 1;
  shell.loads = 0;
  window.history.replaceState(null, "", "/");
});

it("a load that was broken off once is asked for again after a third of a second", async () => {
  vi.useFakeTimers();
  let calls = 0;
  const load = async () => {
    calls += 1;
    if (calls === 1) throw new Error("the network changed under it");
    return "the mailbox";
  };
  const result = loadAgain(load);
  await vi.advanceTimersByTimeAsync(299);
  expect(calls).toBe(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(await result).toBe("the mailbox");
  expect(calls).toBe(2);
});

it("a load that keeps failing is asked for four times and its last failure stands", async () => {
  vi.useFakeTimers();
  const failures = [
    new Error("the first break"),
    new Error("the second break"),
    new Error("the third break"),
    new Error("the last break"),
  ];
  let calls = 0;
  const load = async () => {
    throw failures[calls++];
  };
  const settled = expect(loadAgain(load)).rejects.toBe(failures[3]);
  await vi.runAllTimersAsync();
  await settled;
  expect(calls).toBe(4);
});

it("offline at the end of a wait, the next ask waits for the browser's own word", async () => {
  vi.useFakeTimers();
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  const takenOff = vi.spyOn(window, "removeEventListener");
  let calls = 0;
  const load = async () => {
    calls += 1;
    if (calls === 1) throw new Error("the network changed under it");
    return "the mailbox";
  };
  const result = loadAgain(load);
  await vi.advanceTimersByTimeAsync(300);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(calls).toBe(1);
  window.dispatchEvent(new Event("online"));
  expect(await result).toBe("the mailbox");
  expect(calls).toBe(2);
  expect(takenOff).toHaveBeenCalledWith("online", expect.any(Function));
});

it("with no word from the browser, the next ask comes twenty seconds later", async () => {
  vi.useFakeTimers();
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  const takenOff = vi.spyOn(window, "removeEventListener");
  let calls = 0;
  const load = async () => {
    calls += 1;
    if (calls === 1) throw new Error("the network changed under it");
    return "the mailbox";
  };
  const result = loadAgain(load);
  await vi.advanceTimersByTimeAsync(300);
  await vi.advanceTimersByTimeAsync(20_000);
  expect(await result).toBe("the mailbox");
  expect(calls).toBe(2);
  expect(takenOff).toHaveBeenCalledWith("online", expect.any(Function));
});

it("a file the server no longer has is thrown at once, asked for once", async () => {
  vi.useFakeTimers();
  const missing = `${location.origin}/_next/static/chunks/mail-file.js`;
  vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 404 })));
  const failure = new Error(`(error: ${missing})`);
  const load = vi.fn(async () => {
    throw failure;
  });
  const settled = expect(loadAgain(load)).rejects.toBe(failure);
  await settled;
  expect(load).toHaveBeenCalledTimes(1);
});

it("a load that stands at once is asked for once and leaves no wait behind", async () => {
  vi.useFakeTimers();
  const load = vi.fn(async () => "the mailbox");
  expect(await loadAgain(load)).toBe("the mailbox");
  expect(load).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

it("the mailbox entry stands when its shell is broken off once", async () => {
  vi.useFakeTimers();
  vi.stubEnv("NEXT_PUBLIC_API_BASE", "/api");
  const entry = await page({ searchParams: Promise.resolve({}) });
  render(entry);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(300);
  });
  expect(screen.getByText("the mailbox stands")).toBeTruthy();
  expect(screen.queryByRole("button", { name: messages.appError.reload })).toBeNull();
  expect(shell.loads).toBe(2);
});

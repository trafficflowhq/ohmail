/** WHAT THE TEST ASKS: a failed calendar change is reported in the language on screen when the result arrives. */
/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useWriteRecovery } from "../../src/calendar/write-recovery.js";

const state = vi.hoisted(() => ({ locale: "en" }));
const report = vi.hoisted(() => vi.fn());
const press = vi.hoisted(() => {
  const waits: { resolve: (heard: { say?: string }) => void; reject: (why: Error) => void }[] = [];
  return {
    waits,
    pressAndHear: () => new Promise<{ say?: string }>((resolve, reject) => waits.push({ resolve, reject })),
  };
});

vi.mock("../../src/text/index.js", () => ({
  useText: (ns: string) => {
    const now = state.locale;
    return (key: string) => `${now}.${ns}.${key}`;
  },
}));
vi.mock("../../src/frame/commands.js", () => ({ useReport: () => report }));
vi.mock("../../src/host/index.js", () => ({ NONE: "none" }));
vi.mock("../../src/calendar/patterns.js", () => ({ useMailPatterns: () => false }));
vi.mock("@ohmail/app-logic/calendar", () => ({ pressAndHear: press.pressAndHear }));

function mount() {
  const port = {
    events: () => [{ record: { id: "r", writes: [] }, refusal: "unavailable", refusedWriteId: "w" }],
  };
  const event = { recordId: "r", ref: { event: "r", occurrence: null }, retryWriteId: "w" };
  return renderHook(() =>
    useWriteRecovery(
      port as unknown as Parameters<typeof useWriteRecovery>[0],
      event as unknown as Parameters<typeof useWriteRecovery>[1],
    ),
  );
}

async function pressThen(settle: "resolve" | "reject", switchTo: "en" | "de" | null) {
  const view = mount();
  act(() => {
    view.result.current.discardWrite?.onPress();
  });
  if (switchTo) {
    state.locale = switchTo;
    view.rerender();
  }
  await act(async () => {
    const wait = press.waits.at(-1);
    if (settle === "resolve") wait?.resolve({ say: "refusal.changed" });
    else wait?.reject(new Error("down"));
  });
}

afterEach(() => {
  cleanup();
  state.locale = "en";
  press.waits.length = 0;
  report.mockClear();
});

it("reports a landed refusal in the language on screen when the result arrives", async () => {
  await pressThen("resolve", "de");
  expect(report).toHaveBeenCalledTimes(1);
  expect(report).toHaveBeenCalledWith("de.event.refusal.changed");
});

it("reports a failed request in the language on screen when it lands", async () => {
  await pressThen("reject", "de");
  expect(report).toHaveBeenCalledTimes(1);
  expect(report).toHaveBeenCalledWith("de.event.refusal.unknown");
});

it("keeps the language of the press when nothing switches", async () => {
  await pressThen("resolve", null);
  expect(report).toHaveBeenCalledTimes(1);
  expect(report).toHaveBeenCalledWith("en.event.refusal.changed");
});

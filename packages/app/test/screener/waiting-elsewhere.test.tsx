/** @vitest-environment jsdom */
/**
 * THE WAITING SECTION'S HELD SET: once Enter widened the words, the letters the section already draws — the
 * waiting rows', the decided senders' and the failed checks' — go out of the rest of the mail, and the set is
 * replaced when the results change.
 */
import type { ReactNode } from "react";
import { renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { createQuickStore, QuickScope } from "@ohmail/app-logic/lists/quick-find";
import type { ScreenerState } from "@ohmail/app-logic/screener";
import { useScreenedSearch } from "../../src/screener/list/Find.js";

const fixture = vi.hoisted(() => ({ model: {} as import("@ohmail/app-logic/screener").ScreenerState }));

vi.mock("../../src/screener/contract.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/screener/contract.js")>();
  const { NONE } = await import("../../src/host/index.js");
  return {
    ...actual,
    useScreener: () => fixture.model,
    useScreenerBeside: () => ({ junk: NONE }),
  };
});

const sender = (name: string, letters: readonly string[]) => ({
  id: `${name} sender`,
  segment: "waiting" as const,
  from: { name, address: `${name.replaceAll(" ", "").toLowerCase()}@shop.test` },
  held: letters.map((id) => ({ id, subject: "the order", time: "", body: "" })),
});

const failed = {
  id: "f",
  from: { name: "Oak", address: "oak@shop.test" },
  subject: "the order",
  time: "",
  mailboxId: "box",
  own: false,
};

const modelOf = (
  waiting: readonly unknown[],
  decided: readonly unknown[] = [],
  failedAtGate: readonly unknown[] = [],
): ScreenerState =>
  ({
    waiting,
    waitingCount: waiting.length,
    spamAllCount: waiting.length,
    suggestedCount: 0,
    screenedOut: [],
    spam: [],
    isExiting: () => false,
    decided,
    failedAtGate,
  }) as unknown as ScreenerState;

const withOak = () =>
  modelOf(
    [sender("Oak", ["h1", "h2"]), sender("Pine", ["other"])],
    [{ sender: sender("Oak West", ["d"]), decision: {} }],
    [failed],
  );

const scope =
  (store: ReturnType<typeof createQuickStore>) =>
  ({ children }: { children: ReactNode }) => (
    <QuickScope.Provider value={store}>{children}</QuickScope.Provider>
  );

const widened = () => {
  const store = createQuickStore();
  store.setQuickWords("screener", "Oak");
  store.widenQuick("screener");
  return store;
};

it("keeps the shown letters out of the widened rest of the mail", () => {
  fixture.model = withOak();
  const store = widened();
  const { result } = renderHook(() => useScreenedSearch("waiting"), { wrapper: scope(store) });
  expect(result.current.matched).toBe(3);
  expect(store.quickHeld("screener")).toEqual(new Set(["h1", "h2", "d", "f"]));
});

it("replaces the held set when the results change", () => {
  fixture.model = withOak();
  const store = widened();
  const { rerender } = renderHook(() => useScreenedSearch("waiting"), { wrapper: scope(store) });
  expect(store.quickHeld("screener")).toEqual(new Set(["h1", "h2", "d", "f"]));
  fixture.model = modelOf([sender("Pine", ["other"])]);
  rerender();
  expect(store.quickHeld("screener")).toEqual(new Set());
});

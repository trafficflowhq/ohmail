/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useScreenedSearch } from "../../src/screener/list/Find.js";

const words = vi.hoisted(() => ({ value: "" }));

vi.mock("@ohmail/app-logic/lists/quick-find", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ohmail/app-logic/lists/quick-find")>();
  return { ...actual, useQuickState: () => ({ words: words.value, widened: false }) };
});

vi.mock("../../src/screener/contract.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/screener/contract.js")>();
  const { NONE } = await import("../../src/host/index.js");
  const address = "team@xn--bcher-kva.test";
  const fixture: Partial<import("@ohmail/app-logic/screener").ScreenerState> = {
    waiting: [
      {
        id: "willow-one",
        segment: "waiting",
        from: { name: "Willow", address },
        held: [{ id: "letter-one", subject: "Atlas", time: "", body: "" }],
      },
    ],
    waitingCount: 1,
    spamAllCount: 0,
    suggestedCount: 0,
    screenedOut: [],
    spam: [],
    isExiting: () => false,
    decided: [],
    failedAtGate: [
      {
        id: "failed-one",
        from: { name: "Willow", address },
        subject: "Atlas",
        time: "",
        mailboxId: "box",
        own: false,
      },
    ],
  };
  const model = fixture as import("@ohmail/app-logic/screener").ScreenerState;
  return {
    ...actual,
    useScreener: () => model,
    useScreenerBeside: () => ({ junk: NONE }),
  };
});

it("finds a waiting sender and a failed check by the domain as the card shows it", () => {
  words.value = "bücher";
  const { result } = renderHook(() => useScreenedSearch("waiting"));
  expect(result.current.matched).toBe(2);
  expect(result.current.all.waiting[0]!.from.address).toBe("team@xn--bcher-kva.test");
  expect(result.current.all.failedAtGate?.[0]!.from.address).toBe("team@xn--bcher-kva.test");
});

it("finds both by the human spelling and the subject together", () => {
  words.value = "bücher atlas";
  const { result } = renderHook(() => useScreenedSearch("waiting"));
  expect(result.current.matched).toBe(2);
});

it("still finds both by the encoded domain", () => {
  words.value = "xn--bcher-kva";
  const { result } = renderHook(() => useScreenedSearch("waiting"));
  expect(result.current.matched).toBe(2);
});

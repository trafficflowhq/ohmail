/** @vitest-environment jsdom */
/** The store's ordering keys are built only for the tier the walker asks for, never on every render. */
import { renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";

const spies = vi.hoisted(() => ({
  start: vi.fn(),
  key: vi.fn((message: { id: string }) => message.id),
}));

vi.mock("@ohmail/client-engine", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ohmail/client-engine")>();
  class FakeWalker {
    readonly subscribe = () => () => {};
    readonly revision = (): number => 0;
    readonly question = (): number => 0;
    readonly info = () => null;
    readonly failureCause = () => null;
    readonly state = (): "unavailable" => "unavailable";
    readonly stop = () => {};
    readonly clear = () => {};
    readonly start = spies.start;
  }
  return { ...actual, StoreSearchWalker: FakeWalker, searchConversationKeyOf: spies.key };
});

vi.mock("../../src/session/session-reask.js", () => ({ useSessionReask: () => false }));

import { useStorePass } from "../../src/search/store-pass.js";

type Engine = Parameters<typeof useStorePass>[0];
type Result = Parameters<typeof useStorePass>[4];

const hit = (id: string) => ({ message: { id } });
const engine = { serverSearchAvailable: () => false } as unknown as Engine;

it("builds no ordering keys while rendering, and maps only the tier asked at each start", () => {
  const withAB = { items: [hit("A")], similar: [hit("B")] } as unknown as Result;
  const withCD = { items: [hit("C")], similar: [hit("D")] } as unknown as Result;
  const { rerender } = renderHook(
    (result: Result) => useStorePass(engine, "", "date_desc", undefined, result, true),
    { initialProps: withAB },
  );
  rerender(withCD);
  expect(spies.key).not.toHaveBeenCalled();
  expect(spies.start).toHaveBeenCalledTimes(1);

  const deviceKeys = spies.start.mock.calls[0]?.[1] as (tier: "exact" | "similar") => readonly string[];
  expect(deviceKeys("similar")).toEqual(["D"]);
  expect(spies.key).toHaveBeenCalledTimes(1);
  expect(deviceKeys("exact")).toEqual(["C"]);
  expect(spies.key).toHaveBeenCalledTimes(2);
  rerender(null);
  expect(deviceKeys("similar")).toEqual([]);
});

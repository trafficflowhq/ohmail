/**
 * WHAT THE TEST ASKS: the row's people label (tooltip and accessible name) names an unnamed thread member with the
 * spelled-out domain, while the address itself keeps its raw spelling.
 */
/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const thread = vi.hoisted(() => ({ current: [] as { name: string | null | undefined; address: string }[] }));

vi.mock("@ohmail/app-logic/reading", () => ({
  useOtherThreadPeople: () => () => thread.current,
}));
vi.mock("../../src/text/index.js", () => ({
  useLocale: () => "de",
  useText: () => (key: string, values: { names: string }) => (key === "row.people" ? values.names : key),
}));

import { useRowPeople } from "../../src/place-list/people.js";

const lead = { name: "Eva", address: ["eva", "example.invalid"].join("@") };
const message = { threadId: "t" } as never;
const second = ["P", "xn--bcher-kva.invalid"].join("@");

afterEach(() => {
  cleanup();
  thread.current = [];
});

it("spells the domain of an unnamed member in the label", () => {
  thread.current = [{ name: null, address: second }];
  const { result } = renderHook(() => useRowPeople());
  const faces = result.current(message, lead);
  expect(faces.peopleLabel).toBe("Eva und P@bücher.invalid");
  expect(faces.people[1]?.address).toBe(second);
});

it("keeps a trimmed real name", () => {
  thread.current = [{ name: "  Max  ", address: second }];
  const { result } = renderHook(() => useRowPeople());
  expect(result.current(message, lead).peopleLabel).toBe("Eva und Max");
});

/**
 * WHAT THE TEST ASKS: a reader on a host without Intl.ListFormat still gets the list row's people label, and gets the
 * joined names where the host has the formatter.
 */
/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const thread = vi.hoisted(() => ({ current: [] as { name: string | null | undefined; address: string }[] }));

vi.mock("@ohmail/app-logic/reading", () => ({
  useOtherThreadPeople: () => () => thread.current,
}));
vi.mock("../../src/text/index.js", () => ({
  useLocale: () => "en",
  useText: () => (key: string, values: { names: string }) => (key === "row.people" ? values.names : key),
}));

import { useRowPeople } from "../../src/place-list/people.js";

const lead = { name: "Eva", address: ["eva", "example.invalid"].join("@") };
const message = { threadId: "t" } as never;
const ben = ["ben", "example.invalid"].join("@");
const lia = ["lia", "example.invalid"].join("@");
const withoutListFormat = () =>
  vi.stubGlobal("Intl", Object.create(Intl, { ListFormat: { value: undefined } }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  thread.current = [];
});

it("lists the thread with a plain join where the host has no list formatter", () => {
  withoutListFormat();
  thread.current = [
    { name: "Ben", address: ben },
    { name: "Lia", address: lia },
  ];
  const { result } = renderHook(() => useRowPeople());
  const faces = result.current(message, lead);
  expect(faces.peopleLabel).toBe("Eva, Ben, Lia");
  expect(faces.people).toHaveLength(3);
  expect(faces.people[2]?.address).toBe(lia);
  expect(faces.peopleMore).toBe("+2");
});

it("needs no list at all for a thread that is only the lead", () => {
  withoutListFormat();
  thread.current = [];
  const { result } = renderHook(() => useRowPeople());
  expect(result.current(message, lead)).toEqual({ people: [lead] });
});

it("joins the same three people as the host does in English", () => {
  thread.current = [
    { name: "Ben", address: ben },
    { name: "Lia", address: lia },
  ];
  const { result } = renderHook(() => useRowPeople());
  expect(result.current(message, lead).peopleLabel).toBe("Eva, Ben and Lia");
});

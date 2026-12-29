/**
 * WHAT THE TEST ASKS: when a mailer copies the address into the name field, the encoded spelling gives way to the
 * readable one in whoOf, junkWho and the second participant of a row's people label, while the address itself keeps
 * its raw spelling.
 */
/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const thread = vi.hoisted(() => ({ current: [] as { name: string | null | undefined; address: string }[] }));

vi.mock("@ohmail/app-logic/reading", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ohmail/app-logic/reading")>()),
  useOtherThreadPeople: () => () => thread.current,
}));
vi.mock("../../src/text/index.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/text/index.js")>()),
  useLocale: () => "de",
  useText: () => (key: string, values: { names: string }) => (key === "row.people" ? values.names : key),
}));

import { whoOf } from "../../src/screener/sender/Sentence.js";
import { junkWho } from "../../src/screener/list/Junk.js";
import { useRowPeople } from "../../src/place-list/people.js";

const lead = { name: "Eva", address: ["eva", "example.invalid"].join("@") };
const message = { threadId: "t" } as never;
const encoded = ["shop", "xn--bcher-kva.invalid"].join("@");

afterEach(() => {
  cleanup();
  thread.current = [];
});

it("reads the address out of a name that only repeats it, encoded", () => {
  const sender = { from: { name: encoded, address: encoded } } as Parameters<typeof whoOf>[0];
  const junk = { from: { name: encoded, address: encoded } } as Parameters<typeof junkWho>[0];
  expect(whoOf(sender)).toBe(["shop", "bücher.invalid"].join("@"));
  expect(junkWho(junk)).toBe(["shop", "bücher.invalid"].join("@"));
  thread.current = [{ name: encoded, address: encoded }];
  const { result } = renderHook(() => useRowPeople());
  const faces = result.current(message, lead);
  expect(faces.peopleLabel).toBe("Eva und " + ["shop", "bücher.invalid"].join("@"));
  expect(faces.people[1]?.address).toBe(encoded);
});

it("keeps a trimmed real name beside an encoded address", () => {
  const sender = { from: { name: "  Buchladen  ", address: encoded } } as Parameters<typeof whoOf>[0];
  const junk = { from: { name: "  Buchladen  ", address: encoded } } as Parameters<typeof junkWho>[0];
  expect(whoOf(sender)).toBe("Buchladen");
  expect(junkWho(junk)).toBe("Buchladen");
  thread.current = [{ name: "  Buchladen  ", address: encoded }];
  const { result } = renderHook(() => useRowPeople());
  expect(result.current(message, lead).peopleLabel).toBe("Eva und Buchladen");
});

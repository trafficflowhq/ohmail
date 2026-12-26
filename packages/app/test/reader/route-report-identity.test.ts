/**
 * The filing report names the sender the same way the letter row does: a display name of only
 * whitespace or only quote marks is blank, so the address must stand in — never "    · News.".
 */
/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { useSenderRoute } from "../../src/reader/contact/route-sender.js";

vi.mock("../../src/frame/index.js", () => ({
  useFrame: () => ({ host: { features: { places: { screener: {} } } } }),
  useReport: () => () => {},
}));
vi.mock("../../src/frame/room.js", () => ({
  useOwnAddresses: () => [],
  usePressWhereOn: () => ({}),
}));
vi.mock("@ohmail/app-logic/engine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ohmail/app-logic/engine")>()),
  useEngineOrNull: () => ({}),
  useDemoMode: () => false,
}));
vi.mock("@ohmail/app-logic/mail-state", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ohmail/app-logic/mail-state")>()),
  useMailboxFacts: () => null,
}));
vi.mock("../../src/text/index.js", () => ({
  useText: () => (key: string) => key,
  useTextLookup: () => (key: string) => key,
}));
vi.mock("../../src/host/index.js", () => ({ NONE: Symbol("none") }));

afterEach(cleanup);

const ADDRESS = ["team", "@", "example.invalid"].join("");

const letterWith = (name: string): EngineMessage =>
  ({ from: { name, address: ADDRESS } }) as unknown as EngineMessage;

function nameOfFor(letter: EngineMessage): string {
  const { result } = renderHook(() => useSenderRoute());
  return result.current!.nameOf(letter);
}

describe("the sender's name in the filing report", () => {
  it("falls back to the address when the name is only whitespace", () => {
    expect(nameOfFor(letterWith("   "))).toBe(ADDRESS);
  });

  it("falls back to the address when the name is only quote marks", () => {
    expect(nameOfFor(letterWith('""'))).toBe(ADDRESS);
  });

  it("keeps a real display name as it is", () => {
    expect(nameOfFor(letterWith("Front Desk"))).toBe("Front Desk");
  });
});

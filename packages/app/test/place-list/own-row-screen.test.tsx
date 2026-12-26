/**
 * WHAT THE TEST ASKS: the screening callback stays off a row written from one's own address, even when the address
 * carries spaces or upper case, and stays on for a different sender at the same domain.
 */
/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useRowContact } from "../../src/place-list/use-row-contact.js";

const show = vi.hoisted(() => vi.fn());
const own = vi.hoisted(() => ["self", "example.invalid"].join("@"));

vi.mock("../../src/frame/commands.js", async () => {
  const { createContext } = await import("react");
  return {
    FrameContext: createContext({
      api: { host: { features: { reader: { Screening: true } } } },
    }),
  };
});
vi.mock("../../src/frame/room.js", () => ({ useOwnAddresses: () => [own] }));
vi.mock("../../src/reader/contact/Contact.js", () => ({
  useOpenCard: () => [null, show, vi.fn()],
}));
vi.mock("../../src/reader/contact/Screening.js", () => ({ Contact: () => null }));

function message(address: string): never {
  return { id: "letter-one", from: { address } } as never;
}

beforeEach(() => {
  show.mockClear();
});

afterEach(cleanup);

it("offers no screening action for the own address with spaces and upper case", () => {
  const { result } = renderHook(() => useRowContact());
  expect(result.current.screen(message(`  ${own.toUpperCase()}  `))).toBeUndefined();
});

it("offers no screening action for an address of only spaces", () => {
  const { result } = renderHook(() => useRowContact());
  expect(result.current.screen(message("   "))).toBeUndefined();
});

it("offers the screening action for a different sender at the same domain", () => {
  const { result } = renderHook(() => useRowContact());
  const address = ["other", "example.invalid"].join("@");
  act(() => {
    result.current.screen(message(address))!(document.body);
  });
  expect(show).toHaveBeenCalledTimes(1);
  expect(show).toHaveBeenCalledWith(expect.objectContaining({ address, messageId: "letter-one" }));
});

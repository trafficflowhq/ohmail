/**
 * WHAT THE TEST ASKS: opening the contact from a mail row names the sender with the whole address when the From
 * name is only whitespace, and keeps a real name as it is.
 */
/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useRowContact } from "../../src/place-list/use-row-contact.js";

const show = vi.hoisted(() => vi.fn());

vi.mock("../../src/frame/commands.js", async () => {
  const { createContext } = await import("react");
  return {
    FrameContext: createContext({
      api: { host: { features: { reader: { Screening: true } } } },
    }),
  };
});
vi.mock("../../src/frame/room.js", () => ({ useOwnAddresses: () => [] }));
vi.mock("../../src/reader/contact/Contact.js", () => ({
  useOpenCard: () => [null, show, vi.fn()],
}));
vi.mock("../../src/reader/contact/Screening.js", () => ({ Contact: () => null }));

const address = ["person", "example.invalid"].join("@");

function message(name: string): never {
  return { id: "letter-one", from: { name, address } } as never;
}

beforeEach(() => {
  show.mockClear();
});

afterEach(cleanup);

it("names the sender with the whole address when the name is only whitespace", () => {
  const { result } = renderHook(() => useRowContact());
  act(() => {
    result.current.screen(message("   "))!(document.body);
  });
  expect(show).toHaveBeenCalledWith(
    expect.objectContaining({ name: address, address, slot: "letter-one from" }),
  );
});

it("keeps a real name", () => {
  const { result } = renderHook(() => useRowContact());
  act(() => {
    result.current.screen(message("Ada West"))!(document.body);
  });
  expect(show).toHaveBeenCalledWith(expect.objectContaining({ name: "Ada West", displayName: "Ada West" }));
});

/**
 * WHAT THE TEST ASKS: when mailbox data arrives the reader puts its own address first, so the row keyed by position
 * shows a different name at the same button. The first press on the new occupant of a slot must open its card, not
 * merely close the previous name's; only the second press on the same address closes it.
 */
/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { useOpenCard, type ContactOf } from "../../src/reader/contact/Contact.js";

afterEach(cleanup);

function contact(name: string, address: string, anchor: HTMLElement): ContactOf {
  return { name, address, slot: "m 0 to", anchor };
}

it("opens the new occupant of a slot on the first press after the order changed", () => {
  const { result } = renderHook(() => useOpenCard());
  const button = document.createElement("button");
  document.body.append(button);
  const ada = contact("Ada", "ada@example.org", button);
  const bo = contact("Bo", "bo@example.org", button);
  try {
    act(() => {
      result.current[1](ada);
    });
    expect(result.current[0]?.address).toBe("ada@example.org");
    act(() => {
      result.current[1](bo);
    });
    expect(result.current[0]).toBe(bo);
    act(() => {
      result.current[1]({ ...bo });
    });
    expect(result.current[0]).toBe(null);
  } finally {
    button.remove();
  }
});

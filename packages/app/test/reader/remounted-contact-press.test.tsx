/**
 * WHAT THE TEST ASKS: after the row's anchor button left the document and a replacement button for the same letter
 * took its place, the first press on that name must open the card with the new anchor, not clear the card.
 */
/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { useOpenCard, type ContactOf } from "../../src/reader/contact/Contact.js";

afterEach(cleanup);

function contact(anchor: HTMLElement, slot = "m from"): ContactOf {
  return { name: "Sam", address: "s@example.org", slot, anchor };
}

it("opens the replacement button when the first press comes after the old anchor was removed", () => {
  const { result } = renderHook(() => useOpenCard());
  const a = document.createElement("button");
  document.body.append(a);
  const b = document.createElement("button");
  try {
    act(() => {
      result.current[1](contact(a));
    });
    expect(result.current[0]?.anchor).toBe(a);
    act(() => {
      a.remove();
      document.body.append(b);
    });
    act(() => {
      result.current[1](contact(b));
    });
    expect(result.current[0]?.anchor).toBe(b);
    act(() => {
      result.current[1](contact(b));
    });
    expect(result.current[0]).toBe(null);
  } finally {
    a.remove();
    b.remove();
  }
});

it("toggles with the slot when the anchor is still connected", () => {
  const { result } = renderHook(() => useOpenCard());
  const a = document.createElement("button");
  document.body.append(a);
  const other = document.createElement("button");
  try {
    act(() => {
      result.current[1](contact(a));
    });
    act(() => {
      result.current[1](contact(a));
    });
    expect(result.current[0]).toBe(null);
    act(() => {
      result.current[1](contact(other, "n to"));
    });
    expect(result.current[0]?.anchor).toBe(other);
    act(() => {
      result.current[2]();
    });
    expect(result.current[0]).toBe(null);
  } finally {
    a.remove();
    other.remove();
  }
});

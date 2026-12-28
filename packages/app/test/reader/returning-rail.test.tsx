/** @vitest-environment jsdom */
/**
 * THE RETURNING RAIL: the keyboard stop the keys place on a letter must stand on that letter, and must leave with
 * it. Walk to the last square, leave, come back: the stop stands whole on the reader's letter again. The text
 * hooks echo their key; the squares and their keys are the real ones.
 */
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Squares } from "../../src/reader/Squares.js";
import { letter } from "./support/fake-mail.js";

vi.mock("../../src/text/index.js", () => ({
  useLocale: () => "en",
  useTimeZone: () => "UTC",
  useText: () => (key: string) => key,
}));

const MESSAGES = Array.from({ length: 30 }, (_, i) => letter(`card-${i}`));
const VARS = { "--sq-y": "12px", "--sq-y-gap": "4px", "--sq-more-y": "16px", "--s2": "2px" } as const;

/** The rail in its column, over the room the tokens give a long conversation. */
function rail(here: number, messages = MESSAGES) {
  const column = document.createElement("div");
  Object.defineProperty(column, "clientHeight", { value: 120, configurable: true });
  return (
    <Squares
      messages={messages}
      walk={{ here, jump: vi.fn(() => true), latestFar: false, refreshLayout: () => undefined }}
      place="column"
      column={column}
    />
  );
}

/** The one square the keyboard stops on: sole, whole, and carrying the ring of the reader's letter. */
function checkStop(square: string): void {
  const stops = document.querySelectorAll<HTMLElement>('[data-square][tabindex="0"]');
  expect(stops).toHaveLength(1);
  expect(stops[0]!.dataset.square).toBe(square);
  expect(stops[0]!.hasAttribute("data-off")).toBe(false);
  expect(stops[0]!.querySelector(".oh-readsquares-ring")).toBeTruthy();
}

beforeEach(() => {
  Object.entries(VARS).forEach(([name, value]) => document.documentElement.style.setProperty(name, value));
});
afterEach(() => {
  cleanup();
  Object.keys(VARS).forEach((name) => document.documentElement.style.removeProperty(name));
});

describe("the rail of a long conversation", () => {
  it("keeps the stop on the reader's letter when the reader returns to it", () => {
    const { rerender } = render(rail(0));
    fireEvent.keyDown(document.querySelector<HTMLElement>('[data-square][tabindex="0"]')!, { key: "End" });
    const end = document.querySelector<HTMLElement>('[data-square="29"]')!;
    expect(end.hasAttribute("data-off")).toBe(false);
    act(() => {
      (document.activeElement as HTMLElement).blur();
    });
    rerender(rail(1));
    checkStop("1");
    rerender(rail(0));
    checkStop("0");
  });

  it("keeps a placed stop while its letter stays the current one", () => {
    const { rerender } = render(rail(0));
    fireEvent.keyDown(document.querySelector<HTMLElement>('[data-square][tabindex="0"]')!, { key: "End" });
    rerender(rail(0, [...MESSAGES]));
    const end = document.querySelector<HTMLElement>('[data-square="29"]')!;
    expect(end.hasAttribute("data-off")).toBe(false);
    expect(end.getAttribute("tabindex")).toBe("0");
  });
});

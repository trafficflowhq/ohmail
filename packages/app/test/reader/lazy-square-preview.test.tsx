/** @vitest-environment jsdom */
/** Tips are stamped only when drawn: holding one square formats that letter's time, the rest stay untouched. */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { Squares } from "../../src/reader/Squares.js";
import { squareStamp } from "@ohmail/app-logic/reader";
import { letter } from "./support/fake-mail.js";

const chosen = vi.hoisted(() => ({ index: null as number | null }));

vi.mock("../../src/text/index.js", () => ({
  useLocale: () => "en",
  useTimeZone: () => "UTC",
  useText: () => (key: string) => key,
}));

vi.mock("@ohmail/app-logic/reader", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ohmail/app-logic/reader")>();
  return { ...actual, squareStamp: vi.fn(actual.squareStamp) };
});

vi.mock("@ohmail/ui/mail", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ohmail/ui/mail")>();
  const { createElement } = await import("react");
  return {
    ...actual,
    ReadSquares: ({ names, tips }: { names: readonly string[]; tips: readonly ReactNode[] }) =>
      createElement(
        "div",
        null,
        ...names.map((name, index) =>
          createElement("span", { "data-testid": "square-name", key: index }, name),
        ),
        chosen.index === null
          ? null
          : createElement("div", { "data-testid": "square-tip" }, tips[chosen.index]),
      ),
  };
});

const LONG_SNIPPET = "the quick brown fox jumps over the lazy dog and then some more text here";
const FOLDED_SNIPPET = "the quick brown fox jumps over the lazy dog and then some more…";
const NOTES = ["a shorter note", "another note"];
function at(date: string, name: string, snippet: string) {
  return letter(name, { date, arrivedAt: date, from: { name, address: `${name}@example` }, snippet });
}
const MESSAGES = [
  at("2026-12-27T12:00:00.000Z", "cedar", LONG_SNIPPET),
  at("2026-12-26T12:00:00.000Z", "dune", NOTES[0]),
  at("2026-12-19T12:00:00.000Z", "elm", NOTES[1]),
];
const WALK = { here: 0, jump: vi.fn(() => true), latestFar: false, refreshLayout: () => undefined };
const SENDERS = ["cedar", "dune", "elm"];
const LINES = [FOLDED_SNIPPET, ...NOTES];
const VIEW = { messages: MESSAGES, walk: WALK, place: "top" as const, column: null, waitForFit: false };

const draw = () => render(<Squares {...VIEW} />);
const named = () => screen.getAllByTestId("square-name").map((element) => element.textContent);

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  chosen.index = null;
  vi.mocked(squareStamp).mockClear();
});

describe("the tip stamps only the held letter", () => {
  it("draws every name with nothing stamped", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-27T18:00:00.000Z"));
    draw();
    expect(named()).toHaveLength(3);
    expect(vi.mocked(squareStamp)).not.toHaveBeenCalled();
  });

  it("stamps only the chosen message when its tip is drawn", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-27T18:00:00.000Z"));
    const view = draw();
    const names = named();
    const real = await vi.importActual<typeof import("@ohmail/app-logic/reader")>("@ohmail/app-logic/reader");
    for (const index of [0, 2, 1]) {
      vi.mocked(squareStamp).mockClear();
      chosen.index = index;
      view.rerender(<Squares {...VIEW} />);
      expect(vi.mocked(squareStamp)).toHaveBeenCalledTimes(1);
      const [message, when, zone, locale, words] = vi.mocked(squareStamp).mock.calls[0];
      expect(message).toBe(MESSAGES[index]);
      const tip = screen.getByTestId("square-tip");
      expect(tip.querySelector(".oh-square-tip-time")?.textContent).toBe(
        real.squareStamp(MESSAGES[index], when, zone, locale, words),
      );
      expect(tip.querySelector(".oh-square-tip-from")?.textContent).toBe(SENDERS[index]);
      expect(tip.lastElementChild?.textContent).toBe(LINES[index]);
      expect(named()).toEqual(names);
    }
  });
});

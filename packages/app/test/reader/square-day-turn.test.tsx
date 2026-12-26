/** @vitest-environment jsdom */
/**
 * The tip's time follows the calendar day: with the same letters, kept across midnight, the stamp must turn from
 * the today's word to yesterday's word without a remount or a props change. The text hooks echo their key, so the
 * word is the key itself and the tip is all there is to read.
 */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { Squares } from "../../src/reader/Squares.js";
import { letter } from "./support/fake-mail.js";

vi.mock("../../src/text/index.js", () => ({
  useLocale: () => "en",
  useTimeZone: () => "UTC",
  useText: () => (key: string) => key,
}));

vi.mock("@ohmail/ui/mail", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ohmail/ui/mail")>();
  const { createElement } = await import("react");
  return {
    ...actual,
    ReadSquares: (props: { tips: readonly ReactNode[] }) =>
      createElement("div", { "data-testid": "square-tip" }, props.tips[0]),
  };
});

/** The evening the letters stand on: a half minute before the day turns. */
const EVENING = "2026-12-25T18:00:00.000Z";

/** The first square's tip time, as the squares hand it over. */
function tipTime(): string {
  return screen.getByTestId("square-tip").querySelector(".oh-square-tip-time")?.textContent ?? "";
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("the square tip's time across midnight", () => {
  it("turns from today to yesterday as the day does, with nothing remounted", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-25T23:59:30.000Z"));
    render(
      <Squares
        messages={[
          letter("first", { date: EVENING, arrivedAt: EVENING }),
          letter("second", { date: EVENING, arrivedAt: EVENING }),
        ]}
        walk={{ here: 0, jump: vi.fn(() => true), latestFar: false, refreshLayout: () => undefined }}
        place="top"
        column={null}
        waitForFit={false}
      />,
    );
    expect(tipTime()).toBe("markToday");
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(tipTime()).toBe("markYesterday");
  });
});

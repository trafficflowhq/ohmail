import { describe, expect, it } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { dayBounds, NO_NARROWING } from "../../src/search/question.js";
import { narrowingMatch } from "../../src/search/narrowing.js";

describe("an older mirror letter on the day the head shows", () => {
  const day = "2026-11-09";
  const bounds = dayBounds(day)!;

  it("keeps a copy with no header date that arrived on the day shown", () => {
    const arrives = narrowingMatch({ ...NO_NARROWING, date: { from: day, to: day } });
    expect(arrives({ date: null, arrivedAt: bounds.first } as EngineMessage)).toBe(true);
  });

  it("dates a letter by the day the head shows when a later header lies outside the day", () => {
    const laterHeader = narrowingMatch({ ...NO_NARROWING, date: { from: day, to: day } });
    expect(laterHeader({ date: "2026-11-15T09:00:00Z", arrivedAt: bounds.first } as EngineMessage)).toBe(
      true,
    );
  });

  it("still refuses a letter the head dates before the day, on its own sort instant", () => {
    const before = narrowingMatch({ ...NO_NARROWING, date: { from: day, to: day } });
    expect(
      before({
        date: null,
        sortAt: dayBounds("2026-11-08")!.first,
        arrivedAt: bounds.first,
      } as EngineMessage),
    ).toBe(false);
  });
});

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

  it("lets the header decide where there is one and no sort instant", () => {
    const matches = narrowingMatch({ ...NO_NARROWING, date: { from: day, to: day } });
    const earlier = dayBounds("2026-11-02")!.first;
    expect(matches({ date: bounds.first, arrivedAt: earlier } as EngineMessage)).toBe(true);
    expect(matches({ date: earlier, arrivedAt: bounds.first } as EngineMessage)).toBe(false);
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

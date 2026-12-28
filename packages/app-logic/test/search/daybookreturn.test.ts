import { describe, expect, it } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { dayBounds, NO_NARROWING } from "../../src/search/question.js";
import { narrowingMatch } from "../../src/search/narrowing.js";

describe("an older letter on its arrival day with an unreadable header date", () => {
  const day = "2026-12-20";
  const bounds = dayBounds(day)!;

  it("keeps a letter whose header date is blank", () => {
    const arrives = narrowingMatch({ ...NO_NARROWING, date: { from: day, to: day } });
    expect(arrives({ date: "", arrivedAt: bounds.first } as EngineMessage)).toBe(true);
  });

  it("keeps a letter whose header date cannot be read", () => {
    const arrives = narrowingMatch({ ...NO_NARROWING, date: { from: day, to: day } });
    expect(arrives({ date: "bad", arrivedAt: bounds.first } as EngineMessage)).toBe(true);
  });

  it("still refuses a letter a readable header dates outside the day", () => {
    const matches = narrowingMatch({ ...NO_NARROWING, date: { from: day, to: day } });
    expect(matches({ date: dayBounds("2026-12-21")!.first, arrivedAt: bounds.first } as EngineMessage)).toBe(
      false,
    );
  });
});

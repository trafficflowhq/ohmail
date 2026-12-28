import { describe, expect, it, vi } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { dayBounds, NO_NARROWING } from "../../src/search/question.js";
import { narrowingMatch } from "../../src/search/narrowing.js";

describe("a row whose header date equals its sort instant is parsed once", () => {
  const day = "2026-12-20";
  const bounds = dayBounds(day)!;

  it("parses each in-day row once and still reads the bounds", () => {
    const rows: EngineMessage[] = [
      { id: "first", date: bounds.first, sortAt: bounds.first, arrivedAt: bounds.first },
      { id: "last", date: bounds.last, sortAt: bounds.last, arrivedAt: bounds.last },
      {
        id: "beyond",
        date: dayBounds("2026-12-21")!.first,
        sortAt: dayBounds("2026-12-21")!.first,
        arrivedAt: dayBounds("2026-12-21")!.first,
      },
    ] as EngineMessage[];
    const matches = narrowingMatch({ ...NO_NARROWING, date: { from: day, to: day } });
    const parse = vi.spyOn(Date, "parse");
    const answers: boolean[] = [];
    let seen: (string | undefined)[] = [];
    try {
      for (const row of rows) answers.push(matches(row));
      seen = parse.mock.calls.map(([value]) => value);
    } finally {
      parse.mockRestore();
    }
    expect(answers).toEqual([true, true, false]);
    expect(seen).toEqual([bounds.first, bounds.last, dayBounds("2026-12-21")!.first]);
  });

  it("does not take an equal but unreadable pair as a usable date", () => {
    const matches = narrowingMatch({ ...NO_NARROWING, date: { from: day, to: day } });
    expect(matches({ date: "bad", sortAt: "bad", arrivedAt: bounds.first } as EngineMessage)).toBe(true);
  });
});

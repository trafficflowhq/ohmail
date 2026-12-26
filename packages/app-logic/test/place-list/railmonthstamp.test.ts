import type { EngineMessage } from "@ohmail/wire";
import { expect, it, vi } from "vitest";
import { monthsOf } from "../../src/history/model.js";

function row(id: string, date: string): EngineMessage {
  return { id, date } as unknown as EngineMessage;
}

function withDateSeen<T>(body: (seen: unknown[]) => T): T {
  const seen: unknown[] = [];
  vi.stubGlobal(
    "Date",
    new Proxy(Date, {
      construct(target, args) {
        seen.push(args[0]);
        return Reflect.construct(target, args);
      },
    }),
  );
  try {
    return body(seen);
  } finally {
    vi.unstubAllGlobals();
  }
}

it("an ordinary stamp after a validated zone joins its segment without a Date parse", () => {
  const rows = [row("first", "2026-03-26T12:00:00.000Z"), row("second", "2026-03-14T09:00:00.000Z")];
  withDateSeen((seen) => {
    expect(monthsOf(rows, "America/New_York")).toEqual([{ month: "2026-03", start: 0, count: 2 }]);
    expect(seen).not.toContain("2026-03-14T09:00:00.000Z");
  });
});

it("a stamp whose day a zone offset can reach still goes through the zone", () => {
  const rows = [
    row("first", "2026-03-26T12:00:00.000Z"),
    row("second", "2026-03-14T09:00:00.000Z"),
    row("edge", "2026-03-01T00:01:00.000Z"),
  ];
  withDateSeen((seen) => {
    expect(monthsOf(rows, "America/New_York")).toEqual([
      { month: "2026-03", start: 0, count: 2 },
      { month: "2026-02", start: 2, count: 1 },
    ]);
    expect(seen).toContain("2026-03-01T00:01:00.000Z");
  });
});

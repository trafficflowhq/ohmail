import type { EngineMessage } from "@ohmail/wire";
import { expect, it, vi } from "vitest";
import { monthsOf } from "../../src/history/model.js";

vi.mock("@ohmail/client-engine", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ohmail/client-engine")>();
  return { ...actual, zonedFields: vi.fn(actual.zonedFields) };
});

const { zonedFields } = await import("@ohmail/client-engine");

function row(id: string, date: string): EngineMessage {
  return { id, date } as unknown as EngineMessage;
}

function zoneDays(): string[] {
  return vi.mocked(zonedFields).mock.calls.map(([when]) => when.toISOString());
}

it("only the month's own last day still asks the zone, whatever the offset", () => {
  const rows = [
    row("may-thirtieth", "2026-05-30T18:00:00.000Z"),
    row("may-twenty-ninth", "2026-05-29T18:00:00.000Z"),
    row("may-twenty-eighth", "2026-05-28T18:00:00.000Z"),
    row("april-thirtieth", "2026-04-30T18:00:00.000Z"),
    row("april-twenty-ninth", "2026-04-29T18:00:00.000Z"),
    row("february-twenty-eighth", "2026-02-28T18:00:00.000Z"),
  ];
  vi.mocked(zonedFields).mockClear();
  expect(monthsOf(rows, "Pacific/Kiritimati")).toEqual([
    { month: "2026-05", start: 0, count: 4 },
    { month: "2026-04", start: 4, count: 1 },
    { month: "2026-03", start: 5, count: 1 },
  ]);
  expect(zoneDays()).toEqual([
    "2026-05-30T18:00:00.000Z",
    "2026-04-30T18:00:00.000Z",
    "2026-02-28T18:00:00.000Z",
  ]);
});

it("a first day of the month still goes through the zone after the zone is known", () => {
  const rows = [
    row("march-second", "2026-03-02T00:01:00.000Z"),
    row("march-first", "2026-03-01T00:01:00.000Z"),
  ];
  vi.mocked(zonedFields).mockClear();
  expect(monthsOf(rows, "America/New_York")).toEqual([
    { month: "2026-03", start: 0, count: 1 },
    { month: "2026-02", start: 1, count: 1 },
  ]);
});

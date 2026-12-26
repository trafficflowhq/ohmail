import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { MessageService } from "../src/message-service.js";
import type { ServiceContext } from "../src/context.js";
import * as clock from "../src/reader-clock.js";
import { zonedMonth, type ZonedMonth } from "../src/reader-clock.js";

/** The shared spies: both grouping queries run through one exec; ts records every bound instant. */
const h = vi.hoisted(() => ({ exec: vi.fn(), tsDates: [] as Date[] }));

vi.mock("@trafficflow/db/dialect", async (importOriginal) => {
  const real = await importOriginal<typeof import("@trafficflow/db/dialect")>();
  return {
    ...real,
    dialect: () => {
      const base = real.pgDialect();
      return {
        ...base,
        lockedMonths: async () => null,
        exec: h.exec,
        ts: (at: Date) => { h.tsDates.push(at); return base.ts(at); },
      };
    },
  };
});

/** One mid-month row per month, January 2016 through December 2025: the same rows both queries answer. */
const rows: Array<[number, Date, string]> = Array.from(
  { length: 120 }, (_, i): [number, Date, string] => [1, new Date(Date.UTC(2016, i, 15)), String(i)]);
const monthsDesc = rows.map(([, at]) => at.toISOString().slice(0, 7)).reverse();

const svc = new MessageService();
const ctx = { db: {}, accountId: "fixture" } as unknown as ServiceContext;

const realZoned = clock.zonedMonth;
let clockSpy: MockInstance | undefined;
beforeEach(() => { h.exec.mockReset(); h.tsDates.length = 0; });
afterEach(() => { clockSpy?.mockRestore(); clockSpy = undefined; });

describe("a local history month window, built once per distinct instant", () => {
  it("a decade of UTC months asks for each of its 122 zoned windows exactly once", async () => {
    // The expected bounds, with the real window builder, before any spy is installed.
    const windows: ZonedMonth[] = [];
    for (let idx = 2015 * 12 + 11; idx <= 2026 * 12; idx += 1) {
      windows.push(realZoned(Math.floor(idx / 12), (idx % 12) + 1, "Europe/Zurich"));
    }
    clockSpy = vi.spyOn(clock, "zonedMonth")
      .mockImplementation((year: number, month: number, zone: string) => realZoned(year, month, zone));
    h.exec.mockResolvedValueOnce(rows).mockResolvedValueOnce(rows);

    const t = await svc.timeline(ctx, { zone: "Europe/Zurich" });

    expect(clockSpy).toHaveBeenCalledTimes(122);
    expect(h.exec).toHaveBeenCalledTimes(2);
    expect(h.tsDates).toEqual(windows.flatMap((w) => [w.start, w.end]));
    expect(t.total).toBe(120);
    // Every month, count and newest row, in descending order.
    expect(t.months).toEqual(rows.map(([, at, id]) => ({
      month: at.toISOString().slice(0, 7), count: 1,
      first: { date: at.toISOString(), id },
    })).reverse());
  });

  it("with no zone stated, one query and no window calls serve the same months", async () => {
    clockSpy = vi.spyOn(clock, "zonedMonth");
    h.exec.mockResolvedValueOnce(rows);

    const t = await svc.timeline(ctx);

    expect(clockSpy).not.toHaveBeenCalled();
    expect(h.exec).toHaveBeenCalledTimes(1);
    expect(t.months.map((m) => m.month)).toEqual(monthsDesc);
  });
});
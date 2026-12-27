import { beforeEach, describe, expect, it, vi } from "vitest";
import { MessageService } from "../src/message-service.js";
import type { ServiceContext } from "../src/context.js";

/** The shared spy: every grouping query runs through this exec. */
const h = vi.hoisted(() => ({ exec: vi.fn() }));

vi.mock("@trafficflow/db/dialect", async (importOriginal) => {
  const real = await importOriginal<typeof import("@trafficflow/db/dialect")>();
  return {
    ...real,
    dialect: () => {
      const base = real.pgDialect();
      return { ...base, lockedMonths: async () => null, exec: h.exec };
    },
  };
});

/** Four month groups, one per month of early 2026, plus an undated tail row for the first query. */
const dated: Array<[number, Date, string]> = Array.from(
  { length: 4 },
  (_, i): [number, Date, string] => [i + 1, new Date(Date.UTC(2026, i, 1, 0, 1)), `id-${i}`],
);
const undatedRow: [number, null, null] = [2, null, null];

const svc = new MessageService();
const ctx = { db: {}, accountId: "fixture" } as unknown as ServiceContext;

beforeEach(() => h.exec.mockReset());

describe("history over the names that are UTC itself", () => {
  it("Etc/UTC, GMT and Etc/GMT keep the grouped answer of an unstated zone, in one statement", async () => {
    h.exec.mockResolvedValueOnce([...dated, undatedRow]);
    const reference = await svc.timeline(ctx);
    expect(h.exec).toHaveBeenCalledTimes(1);
    expect(reference.total).toBe(12);
    expect(reference.undated).toBe(2);

    for (const zone of ["Etc/UTC", "GMT", "Etc/GMT"]) {
      h.exec.mockReset();
      h.exec.mockResolvedValueOnce([...dated, undatedRow]).mockResolvedValue(dated);

      const t = await svc.timeline(ctx, { zone });

      expect(t).toEqual(reference);
      expect(h.exec).toHaveBeenCalledTimes(1);
    }
  });

  it("Europe/London still asks for its own months in a second statement", async () => {
    h.exec.mockResolvedValueOnce([...dated, undatedRow]).mockResolvedValue(dated);

    const t = await svc.timeline(ctx, { zone: "Europe/London" });

    expect(h.exec).toHaveBeenCalledTimes(2);
    expect(t.months.map((m) => m.month)).toEqual(["2026-04", "2026-03", "2026-02", "2026-01"]);
  });
});
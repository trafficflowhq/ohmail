import { describe, it, expect, vi, beforeEach } from "vitest";
import { TagsService } from "../src/tags-service.js";
import type { ServiceContext } from "../src/context.js";

const now = new Date("2026-12-25T12:00:00Z");

const h = vi.hoisted(() => ({
  materializeTag: vi.fn(),
  recordChange: vi.fn(() => 17n),
  update: vi.fn(),
  set: vi.fn(),
  where: vi.fn(),
  returning: vi.fn(),
}));

vi.mock("../src/context.js", () => ({
  bridgeTx: (x: unknown) => x,
  withAccountTx: async (ctx: { db: unknown }, fn: (tx: unknown) => unknown) => fn(ctx.db),
  claimOrLose: vi.fn(),
}));

vi.mock("@trafficflow/db", () => ({
  tags: {},
  assertAccountOrganizes: vi.fn(async () => undefined),
  recordChange: h.recordChange,
}));

vi.mock("../src/dto/materialize.js", () => ({
  tagRowToDTO: (t: { id: string; name: string; hue: string; createdAt: Date; updatedAt: Date }) => ({
    id: t.id, name: t.name, hue: t.hue,
    createdAt: t.createdAt.toISOString(), updatedAt: t.updatedAt.toISOString(),
  }),
  materializeTag: h.materializeTag,
}));

vi.mock("@trafficflow/core/adapters/organizer-profile-store", () => ({ MAX_TAG_NAME_CHARS: 100 }));
vi.mock("@trafficflow/db/dialect", () => ({ dialect: vi.fn() }));
vi.mock("drizzle-orm", () => ({ and: vi.fn(), eq: vi.fn(), asc: vi.fn(), sql: vi.fn() }));

const born = { id: "t", name: "Work", hue: "moss", createdAt: now, updatedAt: now };
const workDto = {
  id: "t", name: "Work", hue: "moss",
  createdAt: "2026-12-25T12:00:00.000Z", updatedAt: "2026-12-25T12:00:00.000Z",
};
const renamedDto = { ...workDto, name: "Trips" };

h.set.mockReturnValue({ where: h.where });
h.where.mockReturnValue({ returning: h.returning });
h.update.mockReturnValue({ set: h.set });

const tx = { update: h.update, select: () => ({ from: () => ({ where: () => [] }) }) };
const ctx = {
  db: { transaction: vi.fn(async (fn: (t: unknown) => Promise<unknown>) => fn(tx)) },
  accountId: "a", now: () => now,
} as unknown as ServiceContext;

describe("a patch answers with the tag this rename wrote", () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it("answers the written row even when a rename lands before the response", async () => {
    h.returning.mockResolvedValue([born]);
    h.materializeTag.mockResolvedValue(renamedDto);
    const res = await new TagsService().update(ctx, "t", { name: "Work" });
    expect(res).toEqual({ dto: workDto, seq: 17 });
    expect(h.returning).toHaveBeenCalledWith();
    expect(h.recordChange).toHaveBeenCalledTimes(1);
    expect(h.materializeTag).not.toHaveBeenCalled();
  });

  it("needs no reread when nothing renames the tag", async () => {
    h.returning.mockResolvedValue([born]);
    h.materializeTag.mockResolvedValue(workDto);
    const res = await new TagsService().update(ctx, "t", { name: "Work" });
    expect(res).toEqual({ dto: workDto, seq: 17 });
    expect(h.materializeTag).not.toHaveBeenCalled();
  });
});
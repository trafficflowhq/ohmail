import { describe, it, expect, vi, beforeEach } from "vitest";
import { TagsService } from "../src/tags-service.js";
import type { ServiceContext } from "../src/context.js";

const now = new Date("2026-12-25T12:00:00Z");

const h = vi.hoisted(() => ({
  claimOrLose: vi.fn(),
  materializeTag: vi.fn(),
  recordChange: vi.fn(() => 17n),
}));

vi.mock("../src/context.js", () => ({
  bridgeTx: (x: unknown) => x,
  withAccountTx: async (ctx: { db: unknown }, fn: (tx: unknown) => unknown) => fn(ctx.db),
  claimOrLose: h.claimOrLose,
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

const born = { id: "t", name: "Work", hue: "moss", createdAt: now, updatedAt: now };
const workDto = {
  id: "t", name: "Work", hue: "moss",
  createdAt: "2026-12-25T12:00:00.000Z", updatedAt: "2026-12-25T12:00:00.000Z",
};
const renamedDto = { ...workDto, name: "Trips" };

const chain = () => ({
  values: () => ({ onConflictDoNothing: () => ({ returning: () => [born] }) }),
});
const ctx = {
  db: { insert: vi.fn(chain), select: () => ({ from: () => ({ where: () => [] }) }) }, accountId: "a", now: () => now,
} as unknown as ServiceContext;

describe("create answers with the tag it just made", () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it("answers the born tag even when a rename lands before the response", async () => {
    h.materializeTag.mockResolvedValue(renamedDto);
    const res = await new TagsService().create(ctx, { name: "Work" }, {
      idempotency: { key: "k", requestHash: "h" },
    });
    expect(res).toEqual({ dto: workDto, seq: 17 });
    expect(h.claimOrLose.mock.calls[0]?.[3]).toEqual({ status: 201, json: workDto, seq: 17 });
    expect(h.materializeTag).not.toHaveBeenCalled();
  });

  it("needs no reread when nothing renames it", async () => {
    h.materializeTag.mockResolvedValue(workDto);
    const res = await new TagsService().create(ctx, { name: "Work" });
    expect(res).toEqual({ dto: workDto, seq: 17 });
    expect(h.materializeTag).not.toHaveBeenCalled();
  });
});
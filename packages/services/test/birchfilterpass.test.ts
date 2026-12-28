import { describe, expect, it, vi } from "vitest";
import { brandDialect } from "@trafficflow/db/dialect";
import type { ServiceContext } from "../src/context.js";
import { SearchService } from "../src/search-service.js";

const builtSpy = vi.hoisted(() => vi.fn(async () => true));
const importingSpy = vi.hoisted(() => vi.fn(async () => false));
const pageSpy = vi.hoisted(() => vi.fn(async () => []));

vi.mock("@trafficflow/core/mail", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@trafficflow/core/mail")>()),
  searchIndexBuilt: builtSpy,
}));
vi.mock("../src/search-coverage.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/search-coverage.js")>()),
  storeStillImporting: importingSpy,
}));
vi.mock("../src/dto/materialize.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/dto/materialize.js")>()),
  materializePage: pageSpy,
}));

const ACCOUNT = "00000000-0000-4000-8000-abcdefabcdef";
const AT = new Date("2026-03-01T09:00:00.000Z");

function world() {
  const db = brandDialect({}, "sqlite");
  const ctx = { db, accountId: ACCOUNT, now: () => AT } as unknown as ServiceContext;
  const facets = vi.fn(async () => ({ total: 0, facets: {}, extras: [0] }));
  const svc = Object.assign(new SearchService(), { facets });
  return { ctx, db, svc, facets };
}

describe("a filter read asks the backfill only when words are searched", () => {
  it("skips the built marker for wordless pages and summaries, and still reads coverage", async () => {
    const { ctx, svc, facets } = world();
    importingSpy.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const page = await svc.page(ctx, { q: "", filters: { unread: true } });
    expect(page.items).toEqual([]);
    expect(page.nextCursor).toBeNull();
    expect(page.importing).toBe(true);
    const sum = await svc.summary(ctx, { q: "", filters: { unread: true } });
    expect(sum.total).toBe(0);
    expect(sum.exact).toBe(true);
    expect(sum.importing).toBeUndefined();
    expect(importingSpy).toHaveBeenCalledTimes(2);
    expect(pageSpy).toHaveBeenCalledTimes(1);
    expect(facets).toHaveBeenCalledTimes(1);
    expect(builtSpy).not.toHaveBeenCalled();
  });

  it("still asks the built marker when words are searched", async () => {
    vi.clearAllMocks();
    const { ctx, db, svc } = world();
    const sentinel = new Error("stop before the rows");
    importingSpy.mockRejectedValueOnce(sentinel);
    await expect(svc.page(ctx, { q: "invoice" })).rejects.toBe(sentinel);
    expect(builtSpy).toHaveBeenCalledTimes(1);
    expect(builtSpy).toHaveBeenCalledWith(db, ACCOUNT);
  });
});
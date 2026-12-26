import { sql } from "../packages/db/test/_maintenance-role-fixture.js";
import { describe, expect, it, vi } from "vitest";
import { SearchService } from "../packages/services/src/search-service.js";
import { HttpAdapter } from "../packages/client-engine/src/adapters/http-adapter.js";

describe("a folder named __proto__ is counted", () => {
  it("by the server's facets", async () => {
    const exec = vi.fn(async () => [
      [0, null, 4, 0],
      [1, "__proto__", 3, 0],
      [1, "INBOX", 1, 0],
    ]);
    const d = { ts: (v: unknown) => v, castInt: (v: unknown) => v, exec };
    const service = new SearchService();
    const facets = await service["facets"](
      { now: () => new Date(0) } as never,
      "dummy db",
      d as never,
      sql`select 1`,
    );
    expect(exec).toHaveBeenCalledTimes(1);
    expect(facets.total).toBe(4);
    const round = JSON.parse(JSON.stringify(facets.facets.folder));
    expect(Object.entries(round)).toEqual([
      ["__proto__", 3],
      ["INBOX", 1],
    ]);
  });

  it("through the HTTP reader", async () => {
    const adapter = new HttpAdapter({
      baseUrl: "https://api.test",
      fetch: async () =>
        Response.json({
          items: [],
          total: 4,
          facets: { folder: { ["__proto__"]: 3, INBOX: 1, bad: "2" } },
        }),
    });
    const answer = await adapter.searchServer("kiln", {});
    const folder = answer.facets!.folder;
    expect(Object.entries(folder)).toEqual([
      ["__proto__", 3],
      ["INBOX", 1],
    ]);
  });
});
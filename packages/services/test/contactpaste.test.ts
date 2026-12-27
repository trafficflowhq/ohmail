import { beforeAll, describe, expect, it } from "vitest";
import { contacts } from "@trafficflow/db";
import { ContactsService } from "../src/contacts-service.js";
import { makeCtx } from "./helpers.js";

/** Pasting a whole address often carries a leading space and a trailing nonbreaking space; the
 * term must still find the contact. Only the edge spaces come off — the pattern, escaping,
 * ordering and paging are untouched. */
describe("GET /contacts — a copied address with edge spaces", () => {
  const service = new ContactsService();
  let world: Awaited<ReturnType<typeof makeCtx>>;

  beforeAll(async () => {
    world = await makeCtx();
    await world.db.insert(contacts).values([
      { accountId: world.accountId, address: "a_b@site.example" },
      { accountId: world.accountId, address: "axb@site.example" },
    ]);
  });

  it("a padded term finds the one contact the bare spelling finds", async () => {
    const bare = await service.list(world.ctx, { q: "a_b@site.example" });
    const padded = await service.list(world.ctx, { q: ` A_B@site.example${" "}` });

    expect(bare.items.map((c) => c.addresses[0])).toEqual(["a_b@site.example"]);
    expect(bare.nextCursor).toBeNull();
    expect(padded.items.map((c) => c.addresses[0])).toEqual(["a_b@site.example"]);
    expect(padded.nextCursor).toBeNull();
  });

  it("a term of only spaces stays literal and matches nothing", async () => {
    const spaces = await service.list(world.ctx, { q: "   " });
    expect(spaces.items).toEqual([]);
    expect(spaces.nextCursor).toBeNull();
  });

  it("refuses a term over the ceiling before any trimming", async () => {
    await expect(service.list(world.ctx, { q: `${" ".repeat(320)}a` })).rejects.toMatchObject({
      code: "validation_failed",
    });
  });
});
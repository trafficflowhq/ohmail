import { describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { messageBodies } from "@trafficflow/db";
import { pgDialect } from "@trafficflow/db/dialect";
import { SearchService } from "../src/index.js";
import { makeCtx, seedMessage, seedSearchDocuments } from "./helpers.js";

/**
 * AN ADDRESS IS ONE WORD OF THE VECTOR: Postgres reads an ASCII address as one `email` token, so the address typed is
 * read off the word index alone. Its fallback had asked every letter with a word starting like the local part
 * (`hello`, `info`) to scan its body with a regex: 1.5 s on 50,000 letters. A compound the parser splits or stems
 * (`node.js`, `hello+tag@`) keeps the fallback.
 */
const render = (q: ReturnType<typeof pgDialect>["search"]["words"] extends (q: string) => infer R ? R : never): string =>
  new PgDialect().sqlToQuery((q as { text: { pred: Parameters<PgDialect["sqlToQuery"]>[0] } }).text.pred).sql;
const pgStore = process.env.OHMAIL_TEST_DIALECT !== "sqlite";

/** Addresses the parser keeps as one `email` word: read off the vectors alone. */
const WHOLE = ["hello@brightmoor.example", "first.last@mail.example.com", "a_b-c@x-y.example", "info2@host9.example"];
/**
 * Addresses it does NOT keep whole (an international host, doubled or trailing punctuation, a host label's edge
 * hyphen, a top-level domain with a digit): read the way a compound is, the body checked for the typed text.
 */
const SPLIT = ["ix@xn--mller-kva.example", "ab--cd@shop.example", "foo-@shop.example", "foo_@shop.example", "foo.-bar@shop.example",
  "foo@a--b.example", "foo@a-.shop.example", "foo@shop.co1", "jo.o-@shop.example"];

describe("an address typed whole", () => {
  it.skipIf(!pgStore)("each address read off the vectors alone is one word of a vector that holds it", async () => {
    const { db } = await makeCtx();
    const d = pgDialect();
    for (const a of WHOLE) {
      expect(render(d.search.words(a)), a).not.toContain("~*");
      const [row] = (await db.execute(sql`select to_tsvector('english', ${`write to ${a} today`})::text as v`) as unknown as { rows: Array<{ v: string }> }).rows;
      expect(row?.v, a).toContain(`'${a}'`);
    }
  });

  it.skipIf(!pgStore)("an address the parser splits keeps its body check, and the letter that holds it is found", async () => {
    const { db, ctx, accountId, mailboxId } = await makeCtx();
    const d = pgDialect();
    const ids = new Map<string, string>();
    for (const a of SPLIT) {
      expect(render(d.search.words(a)), a).toContain("~*");
      const id = await seedMessage(db, accountId, mailboxId, { subject: "Offer", folder: "INBOX" });
      await db.insert(messageBodies).values({ messageId: id, accountId, text: `Write to ${a} for the offer.` });
      ids.set(a, id);
    }
    await seedSearchDocuments(db, accountId);
    for (const a of SPLIT) {
      const r = await new SearchService().search(ctx, { q: a, parts: "page" });
      expect(r.items.map((m) => m.id), a).toContain(ids.get(a));
    }
  });

  it("is read off the vectors alone; a split compound keeps its body check", () => {
    const d = pgDialect();
    expect(render(d.search.words("hello@brightmoor.example"))).not.toContain("~*");
    for (const q of ["node.js", "inv-209900123.pdf", "hello+tag@brightmoor.example", "hello@brightmoor"]) expect(render(d.search.words(q)), q).toContain("~*");
  });

  it.skipIf(!pgStore)("finds the letter that holds it, in its body or its head, and not one that only says hello", async () => {
    const { db, ctx, accountId, mailboxId } = await makeCtx();
    const inBody = await seedMessage(db, accountId, mailboxId, { subject: "Offer", folder: "INBOX" });
    await db.insert(messageBodies).values({ messageId: inBody, accountId, text: "Write to Hello@Brightmoor.example for the offer." });
    const fromIt = await seedMessage(db, accountId, mailboxId, { subject: "Hi", from: "hello@brightmoor.example", folder: "INBOX" });
    const greeting = await seedMessage(db, accountId, mailboxId, { subject: "Greetings", folder: "INBOX" });
    await db.insert(messageBodies).values({ messageId: greeting, accountId, text: "hello there, see brightmoor.example" });
    await seedSearchDocuments(db, accountId);
    const r = await new SearchService().search(ctx, { q: "hello@brightmoor.example", parts: "page" });
    expect(new Set(r.items.map((m) => m.id))).toEqual(new Set([inBody, fromIt]));
    expect(r.tier).toBe("exact");
  });
});

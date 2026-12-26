import { describe, expect, it } from "vitest";
import { reindexMessageSearch } from "@trafficflow/core/mail";
import { SearchService } from "../src/index.js";
import { makeCtx } from "./helpers.js";
import { BASE_AT, WORD, newThread, seedLetter } from "./_search-conversations-fixture.js";

/**
 * ONE SENDER COUNTED ONCE WHEN THE FACET SPELLINGS DIFFER. Oak and oak in one conversation, oak in
 * another and Birch in a third: grouped the answer is oak 2, birch 1; per letter it is oak 3, birch
 * 1. Grouping by the address as delivered splits the person across chips.
 */
const svc = new SearchService();

type Result = Awaited<ReturnType<typeof SearchService.prototype.search>>;

/** Each sender entry as [lowercase local part, count], in the order the service returned them. */
const entries = (r: Result): [string, number][] =>
  (r.facets?.sender ?? []).map((x) => [x.address.split("@")[0]!.toLowerCase(), x.count]);

async function world() {
  const { db, ctx, accountId, mailboxId } = await makeCtx(new Date(BASE_AT + 3600000));
  const thread = await newThread(db, accountId, WORD);
  const senders = ["Oak@example.invalid", "oak@example.invalid", "oak@example.invalid", "Birch@example.invalid"];
  const ids: string[] = [];
  for (let i = 0; i < senders.length; i++) {
    const id = await seedLetter(db, accountId, mailboxId, {
      subject: WORD, from: senders[i]!, at: BASE_AT + i * 60000, threadId: i < 2 ? thread : null,
    });
    await reindexMessageSearch(db as never, accountId, id);
    ids.push(id);
  }
  return { ctx, ids };
}

let shared: Promise<Awaited<ReturnType<typeof world>>> | undefined;
const seedOnce = () => (shared ??= world());

describe("sender facets count one sender once across spellings", () => {
  it("grouped, Oak and oak stand for the one person", async () => {
    const { ctx } = await seedOnce();
    const r = await svc.search(ctx, { q: WORD, parts: "summary", group: "conversation" });
    expect(entries(r)).toEqual([["oak", 2], ["birch", 1]]);
  });

  it("per letter, all three Oak letters land on one chip and Birch keeps its spelling", async () => {
    const { ctx } = await seedOnce();
    const r = await svc.search(ctx, { q: WORD, parts: "summary" });
    expect(entries(r)).toEqual([["oak", 3], ["birch", 1]]);
    expect(r.facets!.sender.find((x) => x.count === 1)!.address).toBe("Birch@example.invalid");
  });
});
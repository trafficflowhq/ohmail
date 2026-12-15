import { eq } from "drizzle-orm";
import { checkPreviewSync } from "./_snippet-sync.js";
import { htmlWordsBackfillPass } from "@ohmail/organizer/html-words-backfill";
import { bridgeTx } from "../../../packages/services/src/context.js";
import { expect, it } from "vitest";
import { accountPass, accounts, messageBodies, messages, writePassProgress } from "@trafficflow/db";
import { materializeMessages } from "../../../packages/services/src/dto/materialize.js";
import { makeCtx, seedMessage } from "../../../packages/services/test/helpers.js";

it("recovers a preview cut inside a style block and hides markup when the body is unavailable", async () => {
  const { db, accountId, mailboxId, ctx } = await makeCtx();
  await db.insert(accounts).values({ id: accountId, name: accountId });
  const text = `<!doctype html><head><style>${"p { color: red; }".repeat(40)}</style></head><body>Ready &amp; waiting</body>`;
  const snippet = text.slice(0, 200);
  const seed = (value: string) =>
    seedMessage(db, accountId, mailboxId, { snippet: value, from: "dispatch@parcel.example" });
  const full = await seed(snippet);
  const missing = await seed(snippet);
  const short = await seed("<html><body>Short &amp; sweet</body></html>");
  const plain = await seed("a < b");
  await db.insert(messageBodies).values({ accountId, messageId: full, text });
  expect(await htmlWordsBackfillPass(bridgeTx(ctx.db), { accountId })).toMatchObject({ filled: 3 });
  const rows = await materializeMessages(ctx.db, accountId, [full, missing, short, plain]);
  expect(rows.get(full)?.snippet).toBe("Ready & waiting");
  expect(rows.get(missing)?.snippet).toBe("");
  expect(rows.get(short)?.snippet).toBe("Short & sweet");
  expect(rows.get(plain)?.snippet).toBe("a < b");
});

it("updates an already synced client one bounded page at a time", async () => {
  await checkPreviewSync((await makeCtx()).db);
});

it("does not overwrite a newer preview between reading and writing a page", async () => {
  const { db, accountId, mailboxId, ctx } = await makeCtx();
  await db.insert(accounts).values({ id: accountId, name: accountId });
  const id = await seedMessage(db, accountId, mailboxId, { snippet: "<html>Old</html>" });
  const store = bridgeTx(ctx.db);
  await writePassProgress(store, accountPass("html_words_backfill", accountId), { doneAt: new Date() });
  await htmlWordsBackfillPass(store, {
    accountId,
    beforeWrite: async () => {
      await db.update(messages).set({ snippet: "New" }).where(eq(messages.id, id));
    },
  });
  expect((await materializeMessages(ctx.db, accountId, [id])).get(id)?.snippet).toBe("New");
});

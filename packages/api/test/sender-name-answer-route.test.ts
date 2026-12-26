import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { apiRoutes, createApp, csrfTokenFor } from "@trafficflow/api";
import { mailboxes, users } from "@trafficflow/db";
import { makeDeps, req, seedSession } from "./helpers.js";

/**
 * THE ANSWER TO "SEND AS …?" ASKS NO SECOND FACTOR, AND HERE IS WHY IT MAY NOT: it carries yes or no and nothing else.
 * The one name it can ever write is the signed-in person's own, read by the server. The Settings edit, which takes any
 * name, still asks for the factor on the very same session.
 */
const app = createApp(apiRoutes);
const OWN = "Mila Brunner";

async function stale() {
  const { db, deps, clock } = await makeDeps();
  const me = await seedSession(db, { now: clock.now(), lastTwofaAt: null });
  await db.update(users).set({ displayName: OWN }).where(eq(users.id, me.userId));
  const [mb] = await db.insert(mailboxes).values({
    accountId: me.accountId, provider: "imap", address: "hello@milabrunner.example",
  }).returning();
  const ask = (method: string, path: string, body: unknown) => app.handle(
    req(method, path, {
      cookie: `__Host-tf_session=${me.token}; __Host-tf_csrf=${csrfTokenFor(me.token)}`,
      headers: { "x-csrf-token": csrfTokenFor(me.token) },
      body: JSON.stringify(body),
    }),
    { ...deps, session: null, idempotency: null },
  );
  const row = async () => (await db.select().from(mailboxes).where(eq(mailboxes.id, mb!.id)))[0]!;
  return { ask, row, at: `/mailboxes/${mb!.id}` };
}

describe("POST /mailboxes/:id/sender-name on a session whose second factor has expired", () => {
  it("yes writes the person's own name as the server has it, and no writes none", async () => {
    const yes = await stale();
    const answer = await yes.ask("POST", `${yes.at}/sender-name`, { use: true });
    expect([answer.status, (await answer.json()).displayName]).toEqual([200, OWN]);
    const no = await stale();
    expect((await no.ask("POST", `${no.at}/sender-name`, { use: false })).status).toBe(200);
    expect(await no.row()).toMatchObject({ displayName: null, senderNameDecidedAt: expect.any(Date) });
  });

  it("no name can ride it: a name for an answer is refused, and one beside the answer is not read", async () => {
    const { ask, row, at } = await stale();
    for (const body of [{ use: "Somebody Else" }, { use: OWN }, { use: null }, { displayName: "Somebody Else" }, {}, { use: 1 }]) {
      expect((await ask("POST", `${at}/sender-name`, body)).status, JSON.stringify(body)).toBe(400);
    }
    expect(await row()).toMatchObject({ displayName: null, senderNameDecidedAt: null });
    await ask("POST", `${at}/sender-name`, { use: true, displayName: "Somebody Else", name: "Somebody Else" });
    expect((await row()).displayName).toBe(OWN);
  });

  it("the Settings edit, which takes any name, still asks for the factor", async () => {
    const { ask, row, at } = await stale();
    const edit = await ask("PATCH", at, { displayName: "Somebody Else" });
    expect([edit.status, (await edit.json()).error.code]).toEqual([403, "step_up_required"]);
    expect((await row()).displayName).toBeNull();
  });
});

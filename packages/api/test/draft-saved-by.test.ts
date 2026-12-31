import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { draftSavedBy } from "@trafficflow/core/outbound-text";
import { drafts } from "@trafficflow/db";
import type { DraftDTO } from "@ohmail/wire";
import { apiRoutes, createApp, type ApiDeps } from "../src/index.js";
import { makeDeps, seedMailbox, seedSession } from "./helpers.js";

const app = createApp(apiRoutes);

async function world() {
  const { db, deps, clock } = await makeDeps();
  const session = await seedSession(db, { now: clock.now() });
  const mailboxId = await seedMailbox(db, { accountId: session.accountId, folders: [{ folder: "INBOX" }] });
  const ask = async (method: string, path: string, body?: unknown, key?: string): Promise<{ status: number; draft: DraftDTO }> => {
    const headers: Record<string, string> = { authorization: `Bearer ${session.token}`, "content-type": "application/json" };
    if (key) headers["idempotency-key"] = key;
    const res = await app.handle(new Request(`http://localhost${path}`, {
      method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }), { ...(deps as ApiDeps), session: null });
    return { status: res.status, draft: (await res.json()) as DraftDTO };
  };
  const words = (body: string) => ({ mailboxId, subject: "Plans", body, to: [], cc: [], bcc: [] });
  return { ask, words, db, clock };
}

describe("a draft says which save its words came from", () => {
  it("names the create, then each save that changed the words, on every read", async () => {
    const { ask, words } = await world();
    const made = await ask("POST", "/drafts", words("one"), "create-key");
    expect(made.draft.savedBy).toBe(draftSavedBy("create-key"));
    const saved = await ask("PUT", `/drafts/${made.draft.id}`, { ...words("two"), ifContentRevision: made.draft.contentRevision }, "save-key");
    expect(saved.draft.savedBy).toBe(draftSavedBy("save:save-key"));
    expect((await ask("GET", `/drafts/${made.draft.id}`)).draft.savedBy).toBe(draftSavedBy("save:save-key"));
  });

  it("the same words saved again keep the save they came from", async () => {
    const { ask, words } = await world();
    const made = await ask("POST", "/drafts", words("one"), "create-key");
    const again = await ask("PUT", `/drafts/${made.draft.id}`, { ...words("one"), ifContentRevision: made.draft.contentRevision }, "other-key");
    expect(again.status).toBe(200);
    expect(again.draft.savedBy).toBe(draftSavedBy("create-key"));
  });

  it("the same words saved again leave the draft's time, which a plan made before goes by; other words move it", async () => {
    const { ask, words, clock } = await world();
    const made = await ask("POST", "/drafts", words("one"), "create-key");
    clock.advance(1000);
    const again = await ask("PUT", `/drafts/${made.draft.id}`, { ...words("one"), ifContentRevision: made.draft.contentRevision }, "other-key");
    expect(again.draft.updatedAt).toBe(made.draft.updatedAt);
    const changed = await ask("PUT", `/drafts/${made.draft.id}`, { ...words("two"), ifContentRevision: made.draft.contentRevision }, "save-key");
    expect(changed.draft.updatedAt).not.toBe(made.draft.updatedAt);
  });

  it("a writer without a key leaves no name, and nobody else's stands over its words", async () => {
    const { ask, words } = await world();
    const made = await ask("POST", "/drafts", words("one"), "create-key");
    const saved = await ask("PUT", `/drafts/${made.draft.id}`, words("two"));
    expect(saved.draft.body).toBe("two");
    expect("savedBy" in saved.draft).toBe(false);
  });

  it("the name ends when something that does not know it changes the content", async () => {
    const { ask, words, db } = await world();
    const made = await ask("POST", "/drafts", words("one"), "create-key");
    await db.update(drafts).set({ body: "one, less a line" }).where(eq(drafts.id, made.draft.id));
    const read = await ask("GET", `/drafts/${made.draft.id}`);
    expect(read.draft.contentRevision).not.toBe(made.draft.contentRevision);
    expect("savedBy" in read.draft).toBe(false);
  });

  it("a refused save changes neither the words nor their name, and the name gives no key away", async () => {
    const { ask, words } = await world();
    const made = await ask("POST", "/drafts", words("one"), "create-key");
    await ask("PUT", `/drafts/${made.draft.id}`, { ...words("two"), ifContentRevision: made.draft.contentRevision }, "save-key");
    const refused = await ask("PUT", `/drafts/${made.draft.id}`, { ...words("three"), ifContentRevision: made.draft.contentRevision }, "late-key");
    expect(refused.status).toBe(409);
    const now = await ask("GET", `/drafts/${made.draft.id}`);
    expect(now.draft).toMatchObject({ body: "two", savedBy: draftSavedBy("save:save-key") });
    expect(JSON.stringify(now.draft)).not.toContain("save-key");
  });
});

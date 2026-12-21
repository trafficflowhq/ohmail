import { describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { createApp, apiRoutes, csrfTokenFor, type ApiDeps } from "@trafficflow/api";
import { accountOfMailbox, mailboxFolders, mailboxes } from "@trafficflow/db";
import { searchIndexBackfillPass } from "@trafficflow/core/mail";
import { dbFor, setFoldersEnabled } from "@trafficflow/services";
import { FIXED_NOW, makeDeps, req, seedBody, seedMailbox, seedMessage, seedSession } from "./helpers.js";

const app = createApp(apiRoutes);
const H = (r: Request, d: ApiDeps): Promise<Response> => app.handle(r, { ...d, session: null, idempotency: null });
const D = (n: number) => new Date(FIXED_NOW.getTime() - n * 60_000);

/**
 * `GET /messages?view=trash|folder&q=`: Trash's and a folder's own field ask the whole list. The answer holds only the
 * letters the words find and says so (`found`), so a caller can tell it from a server that ignored the words.
 */
describe("GET /messages with words", () => {
  it("Trash and a folder answer only what their words find, and say so", async () => {
    const { db, deps } = await makeDeps();
    const s = await seedSession(db, { now: FIXED_NOW });
    const mb = await seedMailbox(db, { accountId: s.accountId });
    await db.update(mailboxes).set({ trashFolder: "Trash" }).where(sql`id = ${mb}::uuid`);
    const seed = async (n: number, folder: string, subject: string, text: string) => {
      const m = await seedMessage(db, { accountId: s.accountId, mailboxId: mb, folder, subject, date: D(n) });
      await seedBody(db, { messageId: m.id, text });
      return m.id;
    };
    const lantern = await seed(1, "INBOX", "Kiln notes", "The brass lantern goes back.");
    const glaze = await seed(2, "INBOX", "Glaze tests", "Three more tiles.");
    const rose = await seed(3, "Clients/Rosa", "Menu card", "The rose, a little smaller.");
    await seed(4, "Clients/Rosa", "Paper", "Same paper as the others.");
    await searchIndexBackfillPass({ db: db as never, accountId: s.accountId });
    for (const id of [lantern, glaze]) {
      await db.execute(sql`update messages set deleted_at = ${FIXED_NOW.toISOString()}::timestamptz where id = ${id}::uuid`);
      await db.execute(sql`update folder_state set desired_folder = 'Trash' where message_id = ${id}::uuid`);
    }
    const [folder] = await db.insert(mailboxFolders).values({
      mailboxId: mb, accountId: accountOfMailbox(mb), folder: "Clients/Rosa", uidvalidity: 1n, uidnext: 1n, highestmodseq: 1n,
    }).returning();
    await setFoldersEnabled({ db: dbFor(db, s.accountId), accountId: s.accountId, userId: null, now: () => FIXED_NOW, requestId: "r" }, true);

    const get = async (path: string) => {
      const res = await H(req("GET", path, { bearer: s.token }), deps);
      return { status: res.status, body: await res.json() };
    };
    const trash = await get("/messages?view=trash&q=lantern");
    expect(trash.status).toBe(200);
    expect(trash.body.found).toBe(true);
    expect(trash.body.items.map((m: { id: string }) => m.id)).toEqual([lantern]);
    expect(trash.body.items[0].restoreTo).toBe("INBOX");

    const inFolder = await get(`/messages?view=folder&folderId=${folder!.id}&q=rose`);
    expect(inFolder.body.found).toBe(true);
    expect(inFolder.body.items.map((m: { id: string }) => m.id)).toEqual([rose]);

    // Without words the lists are what they were, and say nothing of words.
    const whole = await get("/messages?view=trash");
    expect(whole.body.found).toBeUndefined();
    expect(whole.body.items).toHaveLength(2);

    expect((await get(`/messages?view=trash&q=${"a".repeat(400)}`)).status).toBe(400);

    // The words travel in a body, as Search's do, so they stay out of every request path and the logs that keep one:
    // the same answer, the same session and request checks.
    const query = `view=folder&folderId=${folder!.id}&q=rose`;
    const body = JSON.stringify({ query });
    const csrf = csrfTokenFor(s.token);
    const read = await H(req("POST", "/messages", {
      body, cookie: `__Host-tf_session=${s.token}; __Host-tf_csrf=${csrf}`, headers: { "x-csrf-token": csrf },
    }), deps);
    expect(read.status).toBe(200);
    expect(await read.json()).toEqual(inFolder.body);
    const bearerRead = await H(req("POST", "/messages", { body: JSON.stringify({ query: "view=trash&q=lantern" }), bearer: s.token }), deps);
    expect(await bearerRead.json()).toEqual(trash.body);
    expect((await H(req("POST", "/messages", { body }), deps)).status).toBe(401);
    expect((await H(req("POST", "/messages", { body, cookie: `__Host-tf_session=${s.token}` }), deps)).status).toBe(403);
    expect((await H(req("POST", "/messages?view=trash", { body, bearer: s.token }), deps)).status).toBe(400);
  });
});

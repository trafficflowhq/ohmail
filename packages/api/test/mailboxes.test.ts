import { dbFor } from "@trafficflow/services";
import { describe, it, expect, vi } from "vitest";
import { createApp, apiRoutes, type ApiDeps } from "@trafficflow/api";
import { mailboxFolders, mailboxes } from "@trafficflow/db";
import { eq } from "drizzle-orm";
import { makeDeps, seedSession, seedSessionFor, seedMailbox, req, FIXED_NOW } from "./helpers.js";

const app = createApp(apiRoutes);
const H = (r: Request, d: ApiDeps): Promise<Response> => app.handle(r, { ...d, session: null, idempotency: null });

describe("mailboxes (read + resync)", () => {
  it("GET /mailboxes lists items with a folder summary and NO credentials field", async () => {
    const { db, deps } = await makeDeps();
    const s = await seedSession(db, { now: FIXED_NOW });
    await seedMailbox(db, {
      accountId: s.accountId, address: "mila@lichtgrat.example",
      folders: [{ folder: "INBOX", highestmodseq: 42n }, { folder: "ohmail/News", highestmodseq: null }],
    });

    const res = await H(req("GET", "/mailboxes", { bearer: s.token }), deps);
    expect(res.status).toBe(200);
    const { items } = await res.json();
    expect(items).toHaveLength(1);
    const mb = items[0];
    expect(mb.address).toBe("mila@lichtgrat.example");
    expect(mb.provider).toBe("imap");
    expect(mb.status).toBe("connected");
    // No credential leakage of any kind.
    expect(mb.credentials).toBeUndefined();
    expect(mb.password).toBeUndefined();
    // Folder summary reflects sync-cursor presence.
    const inbox = mb.folders.find((f: { folder: string }) => f.folder === "INBOX");
    expect(inbox.hasSyncCursor).toBe(true);
    const feed = mb.folders.find((f: { folder: string }) => f.folder === "ohmail/News");
    expect(feed.hasSyncCursor).toBe(false);
    // Each folder's own count as the server stated it, null before a cycle opened it.
    expect([inbox.serverExists, feed.serverExists]).toEqual([null, null]);
    await db.update(mailboxFolders).set({ serverExists: 3_412 }).where(eq(mailboxFolders.folder, "INBOX"));
    const again = (await (await H(req("GET", "/mailboxes", { bearer: s.token }), deps)).json()).items[0];
    expect(again.folders.find((f: { folder: string }) => f.folder === "INBOX").serverExists).toBe(3_412);
  });

  it("GET /mailboxes/:id returns the DTO; a cross-account id → 404", async () => {
    const { db, deps } = await makeDeps();
    const owner = await seedSession(db, { now: FIXED_NOW, token: "owner-tok" });
    const other = await seedSession(db, { now: FIXED_NOW, token: "other-tok" });
    const id = await seedMailbox(db, { accountId: owner.accountId });

    const ok = await H(req("GET", `/mailboxes/${id}`, { bearer: owner.token }), deps);
    expect(ok.status).toBe(200);
    expect((await ok.json()).id).toBe(id);

    const cross = await H(req("GET", `/mailboxes/${id}`, { bearer: other.token }), deps);
    expect(cross.status).toBe(404);
  });

  it("POST /mailboxes/:id/resync → 202: queued, and clears the folder sync cursors", async () => {
    const { db, deps } = await makeDeps();
    const s = await seedSession(db, { now: FIXED_NOW });
    const id = await seedMailbox(db, {
      accountId: s.accountId, folders: [{ folder: "INBOX", highestmodseq: 99n }],
    });

    const res = await H(req("POST", `/mailboxes/${id}/resync`, { bearer: s.token }), deps);
    expect(res.status).toBe(202);
    const receipt = await res.json();
    expect(receipt.status).toBe("queued");
    expect(Number.isFinite(Date.parse(receipt.requestedAt))).toBe(true);

    // The worker re-scans because the CONDSTORE cursor was reset.
    const [folder] = await db.select().from(mailboxFolders).where(eq(mailboxFolders.mailboxId, id));
    expect(folder!.highestmodseq).toBeNull();
  });

  it("resync of another account's mailbox → 404", async () => {
    const { db, deps } = await makeDeps();
    const owner = await seedSession(db, { now: FIXED_NOW, token: "owner-tok" });
    const other = await seedSession(db, { now: FIXED_NOW, token: "other-tok" });
    const id = await seedMailbox(db, { accountId: owner.accountId });
    expect((await H(req("POST", `/mailboxes/${id}/resync`, { bearer: other.token }), deps)).status).toBe(404);
  });

  it.each(["managed", "selfhost"] as const)("queues an ordinary check for a read-only mailbox on %s", async (flavor) => {
    const { db, deps } = await makeDeps();
    const owner = await seedSession(db, { now: FIXED_NOW });
    const id = await seedMailbox(db, {
      accountId: owner.accountId, folders: [{ folder: "INBOX", highestmodseq: 99n }],
    });
    const sibling = await seedMailbox(db, { accountId: owner.accountId });
    const retryAfter = new Date("2099-01-01T00:00:00.000Z");
    await db.update(mailboxes).set({
      organizerRole: "reader", status: "error", errorCode: "connect", retryAfter,
    }).where(eq(mailboxes.id, id));
    const hosted = {
      ...deps,
      hello: {
        flavor, needsSetup: false,
        auth: { password: true, totp: true, webauthn: true, publicSignup: false },
        features: { sse: false, staging: false, ai: false, pairing: false, remoteImages: false, scheduleFiles: false },
      },
    };

    const res = await H(req("POST", `/mailboxes/${id}/resync`, { bearer: owner.token }), hosted);
    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({ status: "queued", readOnlyCheck: true });
    const [row] = await db.select().from(mailboxes).where(eq(mailboxes.id, id));
    expect(row).toMatchObject({ organizerRole: "reader", status: "error", retryAfter });
    expect(row!.syncRequestedAt).not.toBeNull();
    const [other] = await db.select().from(mailboxes).where(eq(mailboxes.id, sibling));
    expect(other!.syncRequestedAt).toBeNull();
    const [folder] = await db.select().from(mailboxFolders).where(eq(mailboxFolders.mailboxId, id));
    expect(folder!.highestmodseq).toBe(99n);
  });

  // ── The forwarding-detection notice's dismissal (mail 0078). Same pipeline as resync —
  //    FULL_PIPELINE (no `raw`): session required, cookie sessions carry CSRF, `work` class
  //    refused unverified (the spend-gate census pins that side). What is proven HERE is the
  //    wire: the press stamps the dismissal and answers the fresh DTO, and a foreign mailbox
  //    id is the same 404 a missing one is. ──
  it("POST /mailboxes/:id/inbound-quiet/dismiss → 200 with the stamped DTO; anonymous → 401; cross-account → 404", async () => {
    const { db, deps } = await makeDeps();
    const owner = await seedSession(db, { now: FIXED_NOW, token: "owner-tok" });
    const other = await seedSession(db, { now: FIXED_NOW, token: "other-tok" });
    const id = await seedMailbox(db, { accountId: owner.accountId });

    // No session at all: refused before any handler runs.
    expect((await H(req("POST", `/mailboxes/${id}/inbound-quiet/dismiss`, {}), deps)).status).toBe(401);
    // Somebody else's mailbox: indistinguishable from a mailbox that does not exist.
    expect((await H(req("POST", `/mailboxes/${id}/inbound-quiet/dismiss`, { bearer: other.token }), deps)).status).toBe(404);

    const res = await H(req("POST", `/mailboxes/${id}/inbound-quiet/dismiss`, { bearer: owner.token }), deps);
    expect(res.status).toBe(200);
    const dto = await res.json();
    expect(dto.id).toBe(id);
    // The dismissal is stamped with the SERVER's clock and rides the DTO — the pressing client
    // settles on the answer instead of waiting a poll tick.
    expect(dto.inboundQuietDismissedAt).toBe(FIXED_NOW.toISOString());
    // Both notice fields are on the wire unconditionally; no episode stands here, so `since`
    // is null — and the dismissal must not have invented one.
    expect(dto.inboundQuietSince).toBeNull();
  });
});

it("shares a pending poll only for tabs with the same confirmed session", async () => {
  const { db, deps } = await makeDeps();
  const first = await seedSession(db, { now: FIXED_NOW });
  const next = await seedSessionFor(db, { accountId: first.accountId, userId: first.userId, now: FIXED_NOW });
  const other = await seedSession(db, { now: FIXED_NOW });
  const id = await seedMailbox(db, { accountId: first.accountId });
  const service = deps.services!.mailbox!;
  const list = service.list.bind(service);
  let release!: () => void;
  const hold = new Promise<void>((done) => { release = done; });
  const lists = vi.spyOn(service, "list").mockImplementationOnce(async (...args) => {
    const rows = await list(...args);
    await hold;
    return rows;
  });
  const checks = vi.spyOn(service, "serviceStatus");
  const poll = (bearer: string, path = "/mailboxes") =>
    H(req("GET", path, { bearer, headers: { "X-Ohmail-Roster-Poll": "1" } }), deps);
  const a = poll(first.token);
  await vi.waitFor(() => expect(lists).toHaveBeenCalledOnce());
  const b = poll(first.token);
  try {
    await vi.waitFor(() => expect(checks).toHaveBeenCalledTimes(2));
    expect((await (await poll(other.token)).json()).items).toEqual([]);
    expect((await (await poll(next.token)).json()).items[0].id).toBe(id);
    expect((await (await poll(first.token, "/mailboxes?counts=1")).json()).items[0].messageCount).toBe(0);
    const manual = await H(req("GET", "/mailboxes", { bearer: first.token }), deps);
    expect((await manual.json()).items[0].id).toBe(id);
  } finally {
    release();
  }
  const answers = await Promise.all([a, b].map(async (answer) => (await answer).json()));
  expect(answers[0].items[0].id).toBe(id);
  expect(answers[1]).toEqual(answers[0]);
  expect(lists).toHaveBeenCalledTimes(5);
  expect((await poll(first.token)).status).toBe(200);
  expect(lists).toHaveBeenCalledTimes(6);
});

it.each(["manual refresh", "next tick"])("a slow roster read cannot be reused after a %s", async (boundary) => {
  const { db, deps } = await makeDeps();
  const { accountId, userId, sessionId } = await seedSession(db, { now: FIXED_NOW });
  const id = await seedMailbox(db, { accountId });
  const service = deps.services!.mailbox!;
  let now = FIXED_NOW;
  const ctx = { db: dbFor(db, accountId), accountId, userId, sessionId, now: () => now, requestId: "poll" };
  let release!: () => void;
  const hold = new Promise<void>((done) => { release = done; });
  vi.spyOn(service, "list").mockImplementationOnce(async () => { await hold; return []; });
  const old = service.poll(ctx);
  if (boundary === "manual refresh") expect((await service.list(ctx))[0]?.id).toBe(id);
  else now = new Date(now.getTime() + 30_000);
  const fresh = service.poll(ctx);
  release();
  expect(await old).toEqual([]);
  expect((await fresh)[0]?.id).toBe(id);
});

it("answers the same mail.mailboxes on a signed-in start", async () => {
  const { db, deps } = await makeDeps();
  const s = await seedSession(db, { now: FIXED_NOW });
  await seedMailbox(db, s);
  const get = (path: string) => H(req("GET", path, { bearer: s.token }), {
    ...deps, bootstrap: { off: [] }, hello: {
      flavor: "managed", needsSetup: false,
      auth: { password: true, totp: true, webauthn: true, publicSignup: false },
      features: { sse: false, staging: false, ai: false, pairing: false, remoteImages: false, scheduleFiles: false },
    },
  });
  const bundled = await get("/bootstrap?v=1");
  expect(bundled.status).toBe(200);
  const direct = await get("/mailboxes");
  expect(direct.status).toBe(200);
  expect((await bundled.json()).mail.mailboxes).toEqual(await direct.json());
});

/**
 * A PHONE SEND WHOSE OUTGOING SERVER SAYS "NOT NOW" ONCE GOES ON THE FIRST PRESS. The real phone
 * engine (`_phone-offline-rig.ts`) with the app's own client composed over its door, as the
 * standalone door composes it, and an outgoing server that answers the send's first AUTH 454. The
 * press waits out the server's named wait queued under its key; the reconnect flush replays that
 * key and the engine re-arms the one reservation: one delivery, one draft row. Cancel during the
 * wait withdraws the key in the engine's store and nothing is ever delivered. Before: the first
 * answer said not retryable, and the press ended "Not sent" for the person to press again.
 *
 * And a photo letter on a slow link whose answer never came back: Send again looks in Sent first,
 * goes under the same Message-ID with the photo, and never twice for one press.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { afterEach, describe, expect, it } from "vitest";
import type { SqlExecutor, SqlRow, SqlValue } from "@ohmail/client-engine";
import {
  Cable, EXPECTED_DIALECT, HOST, ON_DEVICE_STORE, PORT, SmtpSink,
  bootPhone, cables, dirs, eventsSince, open, post, relaunch, seedMailboxId, withServer, type Phone,
} from "./_phone-offline-rig.js";
import { serviceUp } from "@trafficflow/db/testing";
import { bootEngine, LOCAL_ENGINE_ORIGIN } from "../../mobile/src/engine/boot.js";
import { installNetworkReader, networkNow } from "../../mobile/src/net/network-door.js";
import { sayArg } from "../../mobile/src/refusal.js";
import { Copy } from "../../mobile/src/copy.js";

/** The run's one probe (test/setup/services.global.ts), at the address this file dials. */
const SERVER_UP = ON_DEVICE_STORE ? serviceUp("greenmail", `${HOST}:${PORT}`).up : false;

const sqlite = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

function mirrorExecutor(file: string): SqlExecutor & { close(): void } {
  const db = new sqlite.DatabaseSync(file);
  return {
    async all(sql: string, params: ReadonlyArray<SqlValue> = []): Promise<SqlRow[]> {
      return db.prepare(sql).all(...params) as SqlRow[];
    },
    async batch(statements): Promise<void> {
      db.exec("BEGIN IMMEDIATE");
      try {
        for (const { sql, params = [] } of statements) db.prepare(sql).run(...params);
        db.exec("COMMIT");
      } catch (err) { db.exec("ROLLBACK"); throw err; }
    },
    close: () => { try { db.close(); } catch { /* already closed */ } },
  };
}

const sinks: SmtpSink[] = [];
afterEach(async () => {
  installNetworkReader(null);
  while (open.length > 0) await open.pop()!.stop().catch(() => undefined);
  while (cables.length > 0) await cables.pop()!.close();
  while (sinks.length > 0) await sinks.pop()!.close();
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});


/** An outgoing server whose n-th AUTH answers "not now"; the launch's own AUTH is the first. */
async function phoneWithSink(notNowAt: number): Promise<{ phone: Phone; sink: SmtpSink }> {
  let auths = 0;
  const sink = new SmtpSink({
    auth: () => (++auths === notNowAt
      ? { ok: false, afterMs: 0, line: "454 4.7.0 Temporary authentication failure" }
      : { ok: true, afterMs: 0 }),
  });
  await sink.open();
  sinks.push(sink);
  const user = `sender-${randomUUID()}@trafficflow.test`;
  const imap = new Cable("reset");
  await imap.open();
  cables.push(imap);
  const dir = mkdtempSync(join(tmpdir(), "ohmail-phone-rearm-"));
  dirs.push(dir);
  const phone = await bootPhone({ user, file: join(dir, "engine.db"), cable: imap, smtp: sink });
  expect(await post(phone, `/local/mailboxes/${seedMailboxId(phone)}/organize`)).toBe(200);
  return { phone, sink };
}

/** The server's named wait, waited out as the engine waits it out. */
const theServersWait = (): Promise<void> => new Promise((r) => setTimeout(r, 2_300));

async function sendsIn(p: Phone): Promise<string[]> {
  const r = await p.exec.all("select status from outbound_sends", []);
  return r.rows.map((row) => String(row[0]));
}

describe.skipIf(ON_DEVICE_STORE)("the default project does not substitute the device schema", () => {
  it("states the premise, so this file cannot pass here by contributing nothing", () => {
    expect(EXPECTED_DIALECT).toBe("pg");
  });
});

describe.runIf(ON_DEVICE_STORE && !SERVER_UP)("the mail server this file measures against", () => {
  it(`is NOT answering on ${HOST}:${PORT} — the cases below measured nothing in this run`, () => {
    expect(SERVER_UP, "the probe says the server answers, so the cases should have RUN").toBe(false);
  });
});


/**
 * DELIVERED, THEN THE PHONE'S NETWORK GONE BEFORE THE SENT COPY: the IMAP cable is cut as the
 * outgoing server takes the end of the message, the app is closed, and it opens again on a network.
 * Before: the copy was owed only in memory and never filed.
 */
describe.runIf(ON_DEVICE_STORE && SERVER_UP)("a phone letter delivered as its network went away", () => {
  it("gets its Sent copy at the next launch, once", async () => {
    const imap = new Cable("reset");
    await imap.open();
    cables.push(imap);
    const sink = new SmtpSink({ auth: () => ({ ok: true, afterMs: 0 }), dataAfterMs: () => { imap.cut(); return 50; } });
    await sink.open();
    sinks.push(sink);
    const user = `owed-${randomUUID()}@trafficflow.test`;
    const dir = mkdtempSync(join(tmpdir(), "ohmail-phone-owed-"));
    dirs.push(dir);
    const phone = await bootPhone({ user, file: join(dir, "engine.db"), cable: imap, smtp: { port: sink.port } });
    const call = async (path: string, method: string, body?: unknown, key?: string) => phone.engine.handle(new Request(`http://sidecar${path}`, {
      method,
      headers: {
        authorization: `Bearer ${phone.engine.sessionToken}`, "content-type": "application/json",
        ...(key ? { "idempotency-key": key } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }));
    const subject = `owed ${randomUUID()}`;
    const created = await call("/drafts", "POST", { mailboxId: seedMailboxId(phone), subject, body: "On my way.", to: R });
    expect(created.status, await created.clone().text()).toBe(201);
    const draftId = (await created.json() as { id: string }).id;
    const sent = await call(`/drafts/${draftId}/send`, "POST", {}, `owed-${randomUUID()}`);
    expect(await sent.json(), `events ${eventsSince(phone, 0)}`).toMatchObject({ status: "sent", sentCopy: "pending" });
    expect(sink.messages).toBe(1);
    await phone.engine.stop();

    imap.mend();
    const again = await relaunch(phone);
    const inSent = (): Promise<number> => withServer(user, async (c) => {
      const lock = await c.getMailboxLock("Sent").catch(() => null);
      if (lock === null) return 0;
      try { const u = await c.search({ subject }, { uid: true }); return Array.isArray(u) ? u.length : 0; } finally { lock.release(); }
    });
    let n = 0;
    for (const t = Date.now(); Date.now() - t < 30_000 && n === 0; await new Promise((r) => setTimeout(r, 500))) n = await inSent();
    expect(n, `no copy in Sent after the relaunch — events ${eventsSince(again, 0)}`).toBe(1);
    expect(sink.messages, "sent again").toBe(1);
  }, 120_000);
});

/** The photo letter: one 684 KB picture. */
const PHOTO = { filename: "photo.jpg", contentType: "image/jpeg", contentBase64: Buffer.alloc(684 * 1024, 0x5a).toString("base64") };

/**
 * A phone on a slow link (SMTP at 1 MB/s through a cable) to an outgoing server that ends each
 * message as scripted: `taken` answers 250, `lost` takes it and drops before the 250, `dropped`
 * drops at DATA, so nothing is taken.
 */
async function slowPhone(ends: Array<"taken" | "lost" | "dropped">) {
  let at = 0;
  const sink = new SmtpSink({
    auth: () => ({ ok: true, afterMs: 0 }),
    dropInData: () => (ends[at] === "dropped" ? (at += 1, true) : false),
    dataEnd: () => (ends[at++] === "lost" ? "drop" : "answer"),
  });
  await sink.open();
  sinks.push(sink);
  const smtp = new Cable("reset", { host: "127.0.0.1", port: sink.port }, 1_000_000);
  await smtp.open();
  cables.push(smtp);
  const user = `photo-${randomUUID()}@trafficflow.test`;
  const imap = new Cable("reset");
  await imap.open();
  cables.push(imap);
  const dir = mkdtempSync(join(tmpdir(), "ohmail-phone-again-"));
  dirs.push(dir);
  const phone = await bootPhone({ user, file: join(dir, "engine.db"), cable: imap, smtp: { port: smtp.port } });
  expect(await post(phone, `/local/mailboxes/${seedMailboxId(phone)}/organize`)).toBe(200);
  return { phone, sink, user };
}

const R = [{ name: "R", address: "r@trafficflow.test" }];
const idOf = (data: string): string | undefined => /^Message-ID:\s*(\S+)/im.exec(data)?.[1];

/** A press of the photo letter whose answer was lost: held, with its row named. */


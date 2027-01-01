/**
 * THE RECORD OF WHOSE COPY THIS IS CANNOT BE WRITTEN at the moment it has to change: the disk is full, or a program holds
 * the file. The old record stands whole then, so nothing may already be there, or stay, that only the new one covers: a
 * new account's session beside the previous account's letters, or the letters of an account that is gone.
 */
import { randomBytes } from "node:crypto";
import fs, { existsSync, mkdirSync, readFileSync, rmdirSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { messages } from "@trafficflow/db/mail";
import { afterEach, describe, expect, it } from "vitest";
import { createCloudSidecar, MIRROR_OWNER_FILE, type CloudSidecar } from "../src/cloud-engine.js";
import { decodeMirrorRecord } from "../src/cloud-origin.js";
import { hostedMailbox, mailboxList } from "./fixtures/hosted-mailbox.js";
import { freshCloudDataDir, freshDataDir } from "./_datadir.js";

const ADDRESS = "me@ohmail.test";
const BOX = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const FIRST = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SECOND = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

const running: CloudSidecar[] = [];
afterEach(async () => { for (const one of running.splice(0)) await one.stop().catch(() => undefined); });
async function stop(engine: CloudSidecar) {
  running.splice(running.indexOf(engine), 1);
  await engine.stop();
}

/** The name a new file is staged under is taken by a folder: every write of it is refused, as on a full disk. */
function refuse(dir: string, name = MIRROR_OWNER_FILE) {
  const staged = join(dir, `${name}.${process.pid}.tmp`);
  mkdirSync(staged);
  return () => rmdirSync(staged);
}
/** The new session stands in its place, and the disk refuses to flush the folder it stands in. */
function refuseFlush(dir: string) {
  const flush = fs.fsyncSync;
  const put = (one: typeof flush) => { fs.fsyncSync = one; syncBuiltinESMExports(); };
  put((fd) => {
    if (sealed(dir) && fs.fstatSync(fd).isDirectory()) throw Object.assign(new Error("EIO: i/o error, fsync"), { code: "EIO" });
    flush(fd);
  });
  return () => put(flush);
}
/** The store takes no write either, so the letters stand until their files go. */
function noRoom(engine: CloudSidecar, dir: string) {
  const store = engine.db as { transaction: unknown };
  const transaction = store.transaction;
  store.transaction = () => Promise.reject(new Error("could not extend file: No space left on device"));
  const record = refuse(dir);
  return () => { record(); store.transaction = transaction; };
}
const record = (dir: string) => decodeMirrorRecord(readFileSync(join(dir, MIRROR_OWNER_FILE), "utf8"));
const sealed = (dir: string) => existsSync(join(dir, "cloud-tokens.seal"));
const subjects = async (engine: CloudSidecar) => (await engine.db.select({ subject: messages.subject }).from(messages)).map((row) => row.subject);

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const ENDED = (path: string) => json({ error: { code: path === "/auth/refresh" ? "refresh_revoked" : "unauthorized", message: "x" } }, 401);
function letter(account: string) {
  const now = new Date().toISOString();
  const id = account.replace(/^.{8}/, "11111111");
  return { type: "message", op: "create", id, seq: 1, updatedAt: now, entity: {
    id, accountId: account, mailboxId: BOX, threadId: null, messageIdHeader: `<${id}@sender.test>`, subject: `A letter of ${account}`,
    from: { name: null, address: "ann@sender.test" }, to: [{ name: null, address: ADDRESS }], cc: [],
    arrivedAt: now, date: now, folder: "INBOX", snippet: "hello", unread: true, lastReadAt: null, hasAttachments: false, attachmentCount: 0,
    sensitivity: { sensitive: false, category: null, no_ai: false, no_forward: false, no_kb: false, priority: false },
    triage: null, labels: [], remoteContent: "none", updatedAt: now,
  } };
}

/** The other end, with one letter for whoever is signed in there. */
function other() {
  const at = { account: FIRST, over: null as null | ((path: string) => Response), ended: [] as (string | null)[] };
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const { pathname } = new URL(input instanceof Request ? input.url : String(input));
    if (at.over) return at.over(pathname);
    if (pathname === "/auth/logout") {
      at.ended.push(new Headers(init?.headers).get("authorization"));
      return new Response(null, { status: 204 });
    }
    if (pathname === "/pair/redeem") {
      return json({ grant: "device-pair", tokens: { accessToken: `access-${at.account}`, refreshToken: `refresh-${at.account}` } }, 200, { "x-ohmail-account": at.account });
    }
    if (pathname === "/mailboxes") return json(mailboxList([hostedMailbox(BOX, ADDRESS)]));
    if (pathname === "/sync/snapshot") return json({ asOfSeq: 1, changes: [letter(at.account)], nextCursor: null, window: { days: 90, minRows: 500 } });
    if (pathname === "/sync") return json({ changes: { creates: [], updates: [], moves: [], deletes: [] }, cursor: "c1", hasMore: false, serverTime: new Date().toISOString() });
    if (pathname === "/messages/bodies") return json({ items: [], nextCursor: null });
    return json({ error: { code: "not_found" } }, 404);
  }) as typeof fetch;
  return { at, fetchImpl };
}

describe("a pairing whose record the disk refuses", () => {
  const HOST = "https://desk.test";
  async function door(pollIntervalMs = 3_600_000) {
    const dir = await freshCloudDataDir("ohmail-record-pair-", { address: ADDRESS, cloudUrl: HOST });
    const keks = { 1: randomBytes(32) };
    const { at, fetchImpl } = other();
    const launch = async () => {
      const engine = await createCloudSidecar({ dataDir: dir, cloudUrl: HOST, address: ADDRESS, keks, fetchImpl, tailnetDoor: true, pollIntervalMs });
      running.push(engine);
      return engine;
    };
    const ask = (engine: CloudSidecar, path: string, method: string, body?: unknown) => engine.handle(new Request(`http://sidecar${path}`, {
      method, headers: { "content-type": "application/json", authorization: `Bearer ${engine.sessionToken}` }, ...(body ? { body: JSON.stringify(body) } : {}),
    }));
    const pair = (engine: CloudSidecar, startOver = false) =>
      ask(engine, "/cloud/pair-redeem", "POST", { token: "code", base: HOST, hostPin: null, ...(startOver ? { startOver } : {}) });
    return { dir, at, launch, ask, pair };
  }

  it("starting over with another account leaves no session beside the first account's letters", async () => {
    const { dir, at, launch, ask, pair } = await door();
    const engine = await launch();
    expect((await pair(engine)).status).toBe(200);
    await expect.poll(() => subjects(engine), { timeout: 20_000 }).toEqual([`A letter of ${FIRST}`]);
    await ask(engine, "/cloud/session", "DELETE");
    expect(sealed(dir)).toBe(false);

    at.account = SECOND;
    const room = refuse(dir);
    expect(await pair(engine, true).then((answer) => answer.status, () => 500)).toBe(500);
    room();
    expect(record(dir)).toMatchObject({ account: FIRST, discardPending: false });
    expect(sealed(dir), "the second account's session stands beside the first account's record").toBe(false);
    await stop(engine);

    const next = await launch();
    expect(next.signedIn()).toBe(false);
    expect((await pair(next, true)).status).toBe(200);
    await stop(next);
    const last = await launch();
    await last.start();
    await expect.poll(() => subjects(last), { timeout: 20_000 }).toEqual([`A letter of ${SECOND}`]);
  }, 90_000);

  it.each([
    ["write the record", (dir: string) => refuse(dir), null],
    ["write the session", (dir: string) => refuse(dir, "cloud-tokens.seal"), FIRST],
    ["flush the session", refuseFlush, FIRST],
  ])("a first pairing that cannot %s keeps no session, here or at the other computer", async (_what, refused, named) => {
    const { dir, at, launch, ask, pair } = await door();
    const engine = await launch();
    const room = refused(dir);
    expect(await pair(engine).then((answer) => answer.status, () => 500)).toBe(500);
    room();
    expect([record(dir).account, sealed(dir), engine.signedIn()]).toEqual([named, false, false]);
    expect(at.ended, "the other computer still lists this one").toEqual([`Bearer access-${FIRST}`]);
    const pressed = performance.now();
    await ask(engine, "/cloud/session", "DELETE");
    expect(performance.now() - pressed, "a sign-out waits for a pairing that is over").toBeLessThan(2_500);
    expect((await pair(engine)).status).toBe(200);
    expect([record(dir).account, sealed(dir)]).toEqual([FIRST, true]);
  }, 60_000);

  it("lets no second account in while the first one's letters could not be removed", async () => {
    const { dir, at, launch, pair } = await door(40);
    const engine = await launch();
    expect((await pair(engine)).status).toBe(200);
    await expect.poll(() => subjects(engine), { timeout: 20_000 }).toEqual([`A letter of ${FIRST}`]);
    const room = noRoom(engine, dir);
    at.over = ENDED;
    await expect.poll(() => readFileSync(join(dir, MIRROR_OWNER_FILE), "utf8"), { timeout: 20_000 }).toBe("");
    room();
    expect(await subjects(engine)).toEqual([`A letter of ${FIRST}`]);

    at.over = null;
    at.account = SECOND;
    for (const startOver of [false, true]) {
      const answer = await pair(engine, startOver);
      expect([answer.status, engine.signedIn()]).toEqual([startOver ? 200 : 409, false]);
    }
    await stop(engine);
    const next = await launch();
    await next.start();
    await expect.poll(() => subjects(next), { timeout: 20_000 }).toEqual([`A letter of ${SECOND}`]);
  }, 90_000);
});

describe("a copy whose mail must go while the disk refuses the record", () => {
  it.each([
    ["the account was deleted", () => json({ error: { code: "account_erased", message: "x" } }, 410, { "X-Ohmail-Account": FIRST })],
    ["the session was ended elsewhere", ENDED],
  ])("%s: the next launch removes the database all the same", async (_why, gone) => {
    const dir = await freshDataDir("ohmail-record-gone-");
    const keks = { 1: randomBytes(32) };
    const { at, fetchImpl } = other();
    const launch = async (tokens?: { accessToken: string; refreshToken: string }) => {
      const engine = await createCloudSidecar({ dataDir: dir, cloudUrl: "https://cloud.test", address: ADDRESS, keks, fetchImpl, pollIntervalMs: 40, ...(tokens ? { tokens } : {}) });
      running.push(engine);
      await engine.start();
      return engine;
    };
    const engine = await launch({ accessToken: "access", refreshToken: "refresh" });
    await expect.poll(() => subjects(engine), { timeout: 20_000 }).toEqual([`A letter of ${FIRST}`]);

    const room = noRoom(engine, dir);
    at.over = gone;
    await expect.poll(() => readFileSync(join(dir, MIRROR_OWNER_FILE), "utf8"), { timeout: 20_000 }).toBe("");
    room();
    const old = join(dir, "pgdata", "of-the-old-database");
    writeFileSync(old, "");
    await stop(engine).catch(() => undefined);

    const next = await launch();
    expect(existsSync(old)).toBe(false);
    expect(await subjects(next)).toEqual([]);
  }, 90_000);
});

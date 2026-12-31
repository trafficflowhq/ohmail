/**
 * The shared bench for the two send-later stories: two devices on the real API and the real
 * engine, the real scheduling pass over PGlite, deliveries counted at the outgoing transport with
 * no SMTP. Every request a device makes is kept — method, path, body, the status the server
 * answered, and the row after it — so a story is judged by the server's own yes, never by a
 * look-alike text.
 */
import type { FetchLike } from "@ohmail/client-engine";
import { HttpAdapter, IndexedDbMirrorStore, OhmailEngine } from "@ohmail/client-engine";
import { UNMETERED_STORAGE_CAP } from "@trafficflow/core/mail";
import { outboundBytes } from "../packages/core/test/outbound-headers.js";
import { randomUUID } from "node:crypto";
import { IDBFactory } from "fake-indexeddb";
import { bindDb, drafts } from "@trafficflow/db";
import { apiRoutes, createApp, type ApiDeps } from "@trafficflow/api";
import { runScheduledSendPass, SCHEDULED_FILES_PLAIN } from "@trafficflow/services";
import type { OpenSendAdapter, OutboundMessage } from "@trafficflow/core";
import { FIXED_NOW, makeDeps, seedMailbox, seedSession } from "../packages/api/test/helpers.js";

export const app = createApp(apiRoutes);
export const DAY = 86_400_000;
export const LETTER = "the appointment";
export const PLAIN = "the daily note";
export const FIRST = "the first words";
export const RECV = [{ name: null, address: "you@example.com" }];

/** Numbers from a seed (mulberry, the same as the last-words story). */
export const numbers = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) >>> 0;
  let t = Math.imul(seed ^ (seed >>> 15), seed | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

type Made = Awaited<ReturnType<typeof makeDeps>>;
type Db = Made["db"];

/** The row as the server holds it after a request: what the device's next answer reads from. */
export type RowState = { status: string; sendAt: string | null; body: string | null };

/** The request an answer came to — so the row after it can be the row the request touched. */
export type RowCtx = { method: string; path: string; response: unknown };

/** One request a device made, with the server's answer, the row after it, and whether the answer
 * was lost on the way back — the server did the work, the device never heard. `seq` is the order
 * the answers landed in, across devices. */
export type Answer = {
  seq: number;
  device: string;
  method: string;
  path: string;
  request: unknown;
  status: number;
  response: unknown;
  row: RowState | null;
  lost: boolean;
};

export type Device = {
  name: string;
  offline: { value: boolean };
  answers: Answer[];
  loseNextAnswer(path?: string): void;
  /** Requests to a path never leave: every one, or with `line` the first, and the whole line goes with it. */
  cutAt(path: RegExp | null, line?: "line"): void;
  /** Hold the next write (any non-GET, or the next to a path) at the device boundary until the promise resolves. */
  holdNextWrite(until: Promise<void>, path?: RegExp): void;
  open(): Promise<void>;
  restart(): Promise<void>;
  pull(): Promise<void>;
  flush(): Promise<void>;
  drain(): Promise<void>;
  dispose(): Promise<void>;
  readonly engine: OhmailEngine;
};

export type Bench = {
  db: Db;
  clock: Made["clock"];
  session: Awaited<ReturnType<typeof seedSession>>;
  mailboxId: string;
  deliveries: OutboundMessage[];
  times: number[];
  holdTheDoor: { value: boolean };
  openTheDoor(): void;
  /** Settles when a letter stands at the held door: the appointment is claimed and not yet sent. */
  atTheDoor(): Promise<void>;
  pass(): Promise<unknown>;
  device(name: string): Device;
  close(): Promise<void>;
};

/** The bench: a seeded account, devices that listen on every request, a counted transport behind
 * a door, and the scheduling pass. `rowAfter` reads the row each answer is followed by. */
export async function makeBench(
  rowAfter?: (db: Db, ctx: RowCtx) => Promise<RowState | null>,
  local = false,
  shared?: Db,
): Promise<Bench> {
  const { db, deps, clock } = await makeDeps(FIXED_NOW, {}, { db: shared });
  if (local) {
    deps.services = { ...deps.services!, scheduledFiles: SCHEDULED_FILES_PLAIN };
    deps.hello = {
      flavor: "local", needsSetup: false,
      auth: { password: false, totp: false, webauthn: false, publicSignup: false },
      features: { sse: false, staging: false, ai: false, pairing: false, remoteImages: false, scheduleFiles: true },
    };
  }
  const session = await seedSession(db, {
    now: clock.now(), accessExpiresAt: new Date(clock.now().getTime() + 90 * DAY),
  });
  const mailboxId = await seedMailbox(db, { accountId: session.accountId, folders: [{ folder: "INBOX" }] });
  const deliveries: OutboundMessage[] = [];
  const times: number[] = [];
  let held = false;
  let openDoor: () => void = () => undefined;
  let arrive: () => void = () => undefined;
  let door: Promise<void> = Promise.resolve();
  let arrived: Promise<void> = Promise.resolve();
  const holdTheDoor = {
    get value() { return held; },
    set value(on: boolean) {
      held = on;
      if (!on) return;
      door = new Promise<void>((resolve) => { openDoor = resolve; });
      arrived = new Promise<void>((resolve) => { arrive = resolve; });
    },
  };
  const transport: OpenSendAdapter = async () => ({
    async send(msg: OutboundMessage) {
      deliveries.push({ ...msg });
      times.push(clock.now().getTime());
      if (held) { arrive(); await door; }
      const providerMessageId = msg.messageId ?? randomUUID();
      if (!local) return { providerMessageId };
      const raw = await outboundBytes(msg, providerMessageId, clock.now());
      return { providerMessageId, appended: { locator: { folder: "Sent", ref: `7:${deliveries.length}` }, raw } };
    },
    async messageInSent() { return false; },
    async close() { /* nothing is open */ },
  });
  if (local) deps.services = { ...deps.services!, sendAdapter: transport };
  const walk = bindDb(db, { account: null });
  const pass = () => runScheduledSendPass(walk, {
    openSendAdapter: transport, now: () => clock.now(),
    ...(local ? { resolveStorageCap: async () => UNMETERED_STORAGE_CAP } : {}),
  });
  let landed = 0;

  const devices: Device[] = [];
  const device = (name: string): Device => {
    const factory = new IDBFactory();
    const offline = { value: false };
    const answers: Answer[] = [];
    let lose: string | undefined;
    let cut: { path: RegExp; line: boolean } | null = null;
    let heldWrite: { until: Promise<void>; path: RegExp | undefined } | null = null;
    let store: IndexedDbMirrorStore | null = null;
    let engine: OhmailEngine | null = null;
    const line: FetchLike = async (url, init) => {
      if (cut?.path.test(new URL(url).pathname)) {
        offline.value ||= cut.line;
        if (cut.line) cut = null;
        throw new TypeError("fetch failed");
      }
      if (offline.value) throw new TypeError("fetch failed");
      const method = init?.method ?? "GET";
      if (heldWrite && method !== "GET" && (heldWrite.path === undefined || heldWrite.path.test(new URL(url).pathname))) {
        const gate = heldWrite.until;
        heldWrite = null;
        await gate;
      }
      const headers = new Headers(init?.headers as HeadersInit | undefined);
      headers.set("authorization", `Bearer ${session.token}`);
      const res = await app.handle(new Request(url, { ...init, headers }), {
        ...(deps as ApiDeps), session: null, idempotency: null,
      });
      const response = await answerBody(res);
      const answer: Answer = {
        seq: (landed += 1), device: name, method, path: new URL(url).pathname,
        request: parseBody(init?.body), status: res.status, response,
        row: rowAfter ? await rowAfter(db, { method, path: new URL(url).pathname, response }) : null,
        lost: false,
      };
      answers.push(answer);
      if (lose !== undefined && answer.path.endsWith(lose)) { lose = undefined; answer.lost = true; throw new TypeError("fetch failed"); }
      return res;
    };
    const open = async (): Promise<void> => {
      store = new IndexedDbMirrorStore({ owner: name, factory });
      engine = new OhmailEngine({
        adapter: new HttpAdapter({ baseUrl: "http://localhost", fetch: line, scheduleFilesCheck: local }),
        store, now: () => clock.now(), outboxAutoReplay: false,
      });
      await engine.start().catch(() => undefined);
    };
    const made: Device = {
      name, offline, answers,
      loseNextAnswer: (path = ""): void => { lose = path; },
      cutAt: (path, whole): void => { cut = path && { path, line: whole === "line" }; },
      holdNextWrite: (until: Promise<void>, path?: RegExp): void => { heldWrite = { until, path }; },
      open,
      restart: async (): Promise<void> => { engine!.dispose(); store!.close(); await open(); },
      pull: async (): Promise<void> => { await engine!.syncOnce().catch(() => undefined); },
      flush: async (): Promise<void> => { await engine!.flushPending(); },
      drain: async (): Promise<void> => { await engine!.flushPending(); await made.pull(); },
      dispose: async (): Promise<void> => { engine?.dispose(); store?.close(); },
      get engine(): OhmailEngine { return engine!; },
    };
    devices.push(made);
    return made;
  };

  const openTheDoor = (): void => { holdTheDoor.value = false; openDoor(); };
  return {
    db, clock, session, mailboxId, deliveries, times, holdTheDoor,
    openTheDoor,
    atTheDoor: () => arrived,
    pass,
    device,
    close: async () => { openTheDoor(); for (const held of devices) await held.dispose(); },
  };
}

export const draftRows = (db: Db) => db.select().from(drafts);

const parseBody = (body: unknown): unknown => {
  if (typeof body !== "string") return null;
  try {
    return JSON.parse(body);
  } catch {
    return body;
  }
};

const answerBody = async (res: Response): Promise<unknown> => {
  try {
    return await res.clone().json();
  } catch {
    return null;
  }
};
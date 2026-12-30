import { calendarSettlementExpiry, type CalendarSettlement } from "./calendar-receipts.js";
import { withoutCalendarMailLink, withoutCalendarMailLinks } from "@trafficflow/core/calendar-privacy";
import type { CalendarAct, CalendarEventRecord, CalendarProposalAct, Cursor } from "@ohmail/wire";
import { recordKey, type MirrorRecord } from "./apply.js";
import { withoutBusyDetail } from "./calendar-cascade.js";
import {
  durableIdbCommit,
  lost,
  durableProbe,
  durableSet,
  type DurableWrite,
} from "./durable.js";
import {
  BaseMirrorStore, MirrorGenerationChanged, carriedOutboxMarks, decideOutboxRow, keyMayCarry, wipeKeepUnion,
  type CalendarDecision, type OutboxNotices, type OutboxRowAct, type OutboxRowVerdict,
} from "./store.js";
import { OutboxNoticeBus, outboxNoticeChannel, type NoticeChannel } from "./outbox-notices.js";
import {
  CALENDAR_BOOTSTRAP_PENDING, CALENDAR_KEEPER_READY, CALENDAR_OUTBOX_TYPE, CALENDAR_SETTLEMENT_TYPE,
  isCalendarOnlySyncType, isCalendarQueueType, isPendingOutboxSend, OUTBOX_ABANDONED_TYPE, OUTBOX_TYPE,
} from "./types.js";

/**
 * Which store lost a write, for the notice's log line. A stable label and not the database name: the name carries
 * the account id, and anything on the page can hear a `window` event.
 */
const MIRROR_STORE = "idb:ohmail-mirror";

const ENTITIES = "entities";
const META = "meta";
const CURSOR_KEY = "cursor";
const CALENDAR_ONLY_KEY = "__calendarOnly";

/**
 * Whose mail this mirror holds; read before anything is hydrated. `load()` strips the `__` keys, so `getMeta` never
 * hands one to a selector.
 */
const OWNER_KEY = "__owner";

/**
 * The fence between tabs: no store may write against a baseline another tab has emptied. Every write that empties
 * this database bumps the counter in its own transaction, and `persist` reads it inside its write transaction and
 * refuses a stale one. Inside, not before: only there is the read sure to belong to the same moment as the write.
 * `load()` strips it.
 */
const GEN_KEY = "__gen";

/**
 * The last write of the server's rows, by any tab. A store that finds the mark it left, or the one it read with the
 * whole copy, knows that nothing on disk is newer than what it holds. `load()` strips it.
 */
const WRITER_KEY = "__writer";
const RETIRED_START_VIEW = "__startView";
const BODY_PREFIX = "message_body:";
const LOCAL_LOADING = Object.freeze({ state: "loading" });

/** The prefix every account-scoped mirror database name starts with. */
export const MIRROR_DB_PREFIX = "ohmail-mirror";

/**
 * The name every early build opened, for every account. Never opened again; {@link purgeLegacyMirror} deletes it.
 */
export const LEGACY_MIRROR_DB = "ohmail-mirror";

/**
 * The database that holds `owner`'s mirror and no one else's: `ohmail-mirror:<account id>`. The id is opaque and no
 * secret from this origin; it stands there as it is, so a person looking at the browser's storage on a support call
 * can tell whose mirror is whose.
 */
export function mirrorDbName(owner: string): string {
  return `${MIRROR_DB_PREFIX}:${owner}`;
}

/** A stored {@link GEN_KEY} as a number; anything unreadable reads as 0, the never-stamped state. */
function generationOf(raw: unknown): number {
  return typeof raw === "number" && Number.isFinite(raw) ? raw : 0;
}

function requestDone<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB request failed"));
  });
}

/** Settle a READ transaction. Reads are out of the door's scope — a refused read already answers. */
function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed"));
  });
}

/**
 * Settle a write transaction through the door, which raises the once-per-session notice when a commit did not land
 * (quota, a closing connection, an abort). Then throw, because the recovery above keeps the records.
 */
async function commitWrite(tx: IDBTransaction): Promise<void> {
  if (await durableIdbCommit(tx, MIRROR_STORE) === "stored") return;
  throw tx.error ?? new Error("IndexedDB transaction aborted");
}

/**
 * The carried rows this database holds, the disk half of {@link wipeKeepUnion}, read in the caller's transaction so
 * the answer belongs to the same moment as the clear. Keys first, then only the rows whose key could carry: a
 * `getAll` would load a whole mailbox to save a few rows.
 */
async function carriedOnDisk(entities: IDBObjectStore): Promise<MirrorRecord[]> {
  const keys = await requestDone(entities.getAllKeys());
  const out: MirrorRecord[] = [];
  for (const key of keys) {
    if (typeof key !== "string" || !keyMayCarry(key)) continue;
    const rec = await requestDone<MirrorRecord | undefined>(entities.get(key));
    if (rec) out.push(rec);
  }
  return out;
}

/** A later event on disk stays, without the detail of a calendar that is shared as busy now. */
async function forgetBusyDetailOnDisk(entities: IDBObjectStore, event: MirrorRecord): Promise<void> {
  if (event.type !== "calendar_event" || event.entity === null) return;
  const key = recordKey("calendar", (event.entity as CalendarEventRecord).calendarId);
  const next = withoutBusyDetail(event, await requestDone(entities.get(key)) as MirrorRecord | undefined);
  if (next !== null) entities.put(next, recordKey(next.type, next.id));
}

/** Both outbox types' key ranges, the only rows a window re-reads when another one writes. */
function outboxRanges(KeyRange: typeof IDBKeyRange): IDBKeyRange[] {
  return [OUTBOX_TYPE, OUTBOX_ABANDONED_TYPE].map((t) => KeyRange.bound(`${t}:`, `${t}:\uffff`));
}

/** Read a detached account's send queue without hydrating, claiming, or creating its mirror. */
export function detachedSendMayWait(owner: string, ceilingMs: number): Promise<boolean> {
  if (typeof indexedDB === "undefined") return Promise.resolve(false);
  return new Promise((resolve) => {
    let db: IDBDatabase | undefined;
    let finished = false;
    const finish = (waits: boolean) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      db?.close();
      resolve(waits);
    };
    const timer = setTimeout(() => finish(true), ceilingMs);
    try {
      const open = indexedDB.open(mirrorDbName(owner));
      let missing = false;
      open.onupgradeneeded = (event) => {
        missing = event.oldVersion === 0;
        open.transaction?.abort();
      };
      open.onerror = () => finish(!missing);
      open.onblocked = () => finish(true);
      open.onsuccess = async () => {
        db = open.result;
        if (finished) { db.close(); return; }
        db.onversionchange = () => finish(true);
        try {
          const read = db.transaction([ENTITIES, META], "readonly");
          const stamp = await requestDone(read.objectStore(META).get(OWNER_KEY));
          if (stamp !== undefined && stamp !== owner) { finish(false); return; }
          const prefix = `${OUTBOX_TYPE}:`;
          const range = typeof IDBKeyRange === "undefined" ? undefined : IDBKeyRange.bound(prefix, `${prefix}\uffff`);
          const scan = read.objectStore(ENTITIES).openCursor(range);
          scan.onerror = () => finish(true);
          scan.onsuccess = () => {
            const current = scan.result;
            if (!current || finished) finish(false);
            else if ((current.value as MirrorRecord).type === OUTBOX_TYPE
              && isPendingOutboxSend((current.value as MirrorRecord).entity)) finish(true);
            else current.continue();
          };
          read.onabort = () => finish(true);
        } catch {
          finish(true);
        }
      };
    } catch {
      finish(true);
    }
  });
}

export interface IndexedDbMirrorStoreOptions {
  calendarOnly?: boolean;
  /**
   * The account this mirror belongs to: a server-verified id, never a client's guess. Required unless
   * {@link IndexedDbMirrorStoreOptions.dbName} is given. It does two jobs:
   * - it names the database ({@link mirrorDbName}), so two accounts on one browser never see each other's mail;
   * - it is stamped inside and checked on every open, so a database written by another account is wiped and not
   *   read. The stamp still holds after a new naming scheme or a restored profile, where the name would not.
   */
  owner?: string;
  /**
   * Overrides the name derived from `owner`, for tests and tools. Without an `owner` there is no ownership stamp:
   * right for a fixture, wrong for a real account's mail. `apps/webapp` never passes it.
   */
  dbName?: string;
  /** Injectable factory — `fake-indexeddb`'s IDBFactory in tests, else global. */
  factory?: IDBFactory;
  /** The notice channel's maker — the browser's `BroadcastChannel` unless a test hands one in. */
  notices?: (name: string) => NoticeChannel | null;
}

/**
 * Delete a mirror database and say which of the three things happened. `onblocked` means another tab still holds it
 * open and nothing was deleted; sign-out must know that, or "your mail is off this browser" would be untrue. A
 * blocked delete settles at once.
 */
type DeleteOutcome = "deleted" | "blocked" | "error";

/**
 * How long a delete or a `databases()` read may go unanswered. A blocked delete stays queued, and a second delete
 * of that name waits behind it with no event at all. Unanswered counts as still here.
 */
export const IDB_ANSWER_BUDGET_MS = 5_000;

function deleteDatabase(factory: IDBFactory, name: string): Promise<DeleteOutcome> {
  return new Promise((resolve) => {
    let req: IDBOpenDBRequest;
    try {
      req = factory.deleteDatabase(name);
    } catch {
      resolve("error");
      return;
    }
    const timer = setTimeout(() => resolve("blocked"), IDB_ANSWER_BUDGET_MS);
    const answer = (outcome: DeleteOutcome): void => { clearTimeout(timer); resolve(outcome); };
    req.onsuccess = () => answer("deleted");
    req.onerror = () => answer("error");
    // NOT a rejection and NOT a hang: another tab is holding the database open, the browser
    // will complete the delete when it closes, and the caller has to be able to say so NOW.
    req.onblocked = () => answer("blocked");
  });
}

/** `databases()` within {@link IDB_ANSWER_BUDGET_MS}; unanswered rejects, read as "could not be asked". */
function listDatabases(factory: IDBFactory): Promise<IDBDatabaseInfo[]> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("databases() did not answer")), IDB_ANSWER_BUDGET_MS);
    factory.databases().then(
      (list) => { clearTimeout(timer); resolve(list); },
      (err: unknown) => { clearTimeout(timer); reject(err); },
    );
  });
}

/**
 * Delete the shared mirror that early builds wrote for every account on this browser. A new name alone would leave
 * the last account's mail readable on disk. Done once, when the first owned mirror is made.
 */
export function purgeLegacyMirror(factory?: IDBFactory): Promise<void> {
  const f = factory ?? (typeof indexedDB !== "undefined" ? indexedDB : undefined);
  if (!f) return Promise.resolve();
  // Hygiene here really IS hygiene — a once-per-install cleanup with no promise attached to
  // it — so the outcome is discarded on purpose. `clearAllMirrors` is the one that reports.
  return deleteDatabase(f, LEGACY_MIRROR_DB).then(() => undefined);
}

/**
 * Every mirror name this origin has ever opened, written down when it is opened. `databases()` does not exist in
 * every browser, and without it a sign-out could only delete the names it already knew and would then call the
 * browser clean over an earlier account's mail. In `localStorage`, because a sign-out's last act needs a
 * synchronous read. Names only; the same sign-out sweeps them. A browser that refuses the write leaves the registry
 * empty.
 */
export const MIRROR_REGISTRY_PREFIX = "ohmail.mirror.";

/**
 * Written once, when a first mirror is opened on an origin that holds no other. From then on the registry has named
 * every mirror, which is what makes a wipe's inventory complete. `databases()` cannot prove that: a name it lists
 * is there, a name it omits may still exist, above all one made before this build. A browser that already held
 * mirrors never gets the mark and its wipes say `partial`, which is true.
 */
const REGISTRY_SINCE = `${MIRROR_REGISTRY_PREFIX}__since`;

/**
 * The origin-wide wipe fence. `versionchange` reaches only open connections: a second tab whose store exists but
 * has not opened yet would create the database again after a sign-out was told the browser is clean. So every store
 * takes this value when it is made and refuses to open once it has moved. A store made afterwards takes the new
 * value.
 */
const WIPE_EPOCH = `${MIRROR_REGISTRY_PREFIX}__epoch`;

function readEpoch(): string {
  try {
    return globalThis.localStorage?.getItem(WIPE_EPOCH) ?? "0";
  } catch {
    return "0";
  }
}

function bumpEpoch(): DurableWrite {
  const now = Number.parseInt(readEpoch(), 10);
  // Through the door, so a blocked storage is said: without it there is no fence, and the wipe reports `partial`.
  return durableSet(WIPE_EPOCH, String((Number.isFinite(now) ? now : 0) + 1), MIRROR_STORE);
}

/**
 * What a wipe can honestly say. `remaining`: the mirror names still on this origin. `inventory`: whether that could
 * be answered completely; an empty list from a browser that cannot say is no clean browser.
 */
export interface WipeVerdict {
  remaining: string[];
  inventory: "complete" | "partial";
}

/**
 * What a fenced store throws from every write path, so that a write does not vanish quietly and a report can carry
 * the sentence.
 */
export const MIRROR_FENCED =
  "this browser's copy of the mailbox was removed by a sign-out; reload the page";

/**
 * Can this browser's registry be trusted? A private mode refuses storage, so an empty registry looks the same as
 * one that was never writable. A round trip tells them apart; where it fails the inventory is `partial` and nobody
 * may claim a clean browser.
 */
function registryReadable(): boolean {
  // `durableProbe` and not `durableSet`: the refusal is the answer asked for, so it raises no notice.
  return durableProbe(`${MIRROR_REGISTRY_PREFIX}__probe`);
}

/**
 * One key per mirror, not one array: `localStorage` has no atomic update, so two tabs opening different mirrors at
 * once would each write the whole list and one name would be lost. On a browser without `databases()` nothing could
 * ever name that database again.
 */
function registry(): string[] {
  const out: string[] = [];
  try {
    const ls = globalThis.localStorage;
    if (!ls) return out;
    for (let i = 0; i < ls.length; i++) {
      const key = ls.key(i);
      if (key !== null && key.startsWith(MIRROR_REGISTRY_PREFIX)) {
        const name = key.slice(MIRROR_REGISTRY_PREFIX.length);
        // `__` members are the registry's own bookkeeping. Read as names, {@link REGISTRY_SINCE} would be swept
        // with the mirrors and no origin could ever answer `complete`.
        if (name !== "" && !name.startsWith("__")) out.push(name);
      }
    }
  } catch {
    /* storage blocked — `registryReadable()` is what turns that into an honest verdict */
  }
  return out;
}

/**
 * Try to set {@link REGISTRY_SINCE}. Called when a store opens and not awaited: it only observes the origin, and
 * without an answer the mark stays unset, which reads as `partial`.
 */
async function anchorRegistry(factory: IDBFactory, mine: string): Promise<void> {
  try {
    if (globalThis.localStorage?.getItem(REGISTRY_SINCE) !== null) return;
    if (typeof factory.databases !== "function") return;
    const present = (await factory.databases())
      .map((i) => i.name)
      .filter((n): n is string => !!n && n !== mine)
      .filter((n) => n === LEGACY_MIRROR_DB || n.startsWith(MIRROR_DB_PREFIX));
    if (present.length === 0) durableSet(REGISTRY_SINCE, "1", MIRROR_STORE);
  } catch {
    /* `databases()` unanswerable: no anchor, and therefore no claim of completeness */
  }
}

/**
 * Record a mirror's name for a browser without `databases()`, and say whether it landed: a refused write makes the
 * next wipe `partial`.
 */
export function rememberMirror(name: string): DurableWrite {
  return durableSet(`${MIRROR_REGISTRY_PREFIX}${name}`, "1", MIRROR_STORE);
}

/**
 * Drop the records of databases that are gone. The one storage write here that does not go through the door: a
 * record left behind costs the next wipe one delete of nothing, and the door's sentence about lost decisions would
 * be wrong for somebody signing out.
 */
function forgetMirrorNames(gone: readonly string[]): void {
  for (const name of gone) {
    try {
      globalThis.localStorage?.removeItem(`${MIRROR_REGISTRY_PREFIX}${name}`);
    } catch {
      /* see the header: the database is already gone and `remaining` already reports it */
    }
  }
}

/**
 * Delete every mirror on this origin, for a sign-out, and answer with the names that are still there. The names
 * come from the old shared one, the caller's own, the registry ({@link rememberMirror}) and `databases()` where it
 * exists. A delete is blocked while another tab holds the database open; this page's own store lets go, a second
 * tab may not. Only an empty `remaining` with a `complete` inventory means that this browser holds no mail.
 * Anything else the caller must say.
 */
export async function clearAllMirrors(
  owner?: string,
  factory?: IDBFactory,
  /**
   * `only: true` deletes `owner`'s mirror and nothing else, for an erased account: another account's mirror is not
   * its to take. The origin's epoch does not move then, it would fence every other account's live store; the named
   * mirror's own connections are fenced by the delete.
   */
  opts: { only?: boolean; mayDelete?: () => boolean } = {},
): Promise<WipeVerdict> {
  const f = factory ?? (typeof indexedDB !== "undefined" ? indexedDB : undefined);
  // No IndexedDB at all: nothing was ever written, so there is nothing to be unsure about.
  if (!f) return { remaining: [], inventory: "complete" };
  if (opts.only === true) {
    if (!owner) return { remaining: [], inventory: "complete" };
    return clearOneMirror(f, mirrorDbName(owner), opts.mayDelete);
  }
  // The epoch moves first, so stores that have not opened yet are fenced too ({@link WIPE_EPOCH}).
  bumpEpoch();
  const names = new Set<string>([LEGACY_MIRROR_DB, ...registry()]);
  if (owner) names.add(mirrorDbName(owner));
  const enumerable = typeof f.databases === "function";
  if (enumerable) {
    try {
      for (const info of await listDatabases(f)) {
        if (info.name && info.name.startsWith(MIRROR_DB_PREFIX)) names.add(info.name);
      }
    } catch {
      /* enumeration refused — the two names above are still deleted */
    }
  }
  const outcomes = await Promise.all(
    [...names].map(async (n) => [n, await deleteDatabase(f, n)] as const),
  );

  /**
   * Then read back. `blocked` means the mail is still on disk. A `deleted` is checked again where the browser can
   * be asked, because another tab may have opened, and so recreated, the name meanwhile. Without `databases()` the
   * delete's own answer is the best there is and is no survival.
   */
  const stillHere = new Set(outcomes.filter(([, o]) => o !== "deleted").map(([n]) => n));
  /**
   * Completeness comes from the registry with its mark ({@link REGISTRY_SINCE}), never from the browser's list,
   * which may omit a database made before this build.
   */
  let inventory: WipeVerdict["inventory"] =
    registryReadable() && globalThis.localStorage?.getItem(REGISTRY_SINCE) !== null
      ? "complete"
      : "partial";
  if (enumerable) {
    try {
      const present = new Set((await listDatabases(f)).map((i) => i.name).filter((n): n is string => !!n));
      // The browser's list may only add a name, never clear one: it can be stale or partial, while `onblocked` is
      // proof that the delete did not happen. Every mirror it names counts, also one this call never tried to
      // delete. Reporting a delete that completed a moment later is the safe error: pressing again answers empty.
      for (const n of present) if (n === LEGACY_MIRROR_DB || n.startsWith(MIRROR_DB_PREFIX)) stillHere.add(n);
    } catch {
      /* the read-back is unavailable: the delete outcomes stand, and `inventory` was never
         resting on this call in the first place */
    }
  }
  const remaining = [...stillHere].sort();
  // The registry keeps only what is still there, so it cannot grow without bound and cannot
  // make a later sign-out re-delete names that are already gone.
  forgetMirrorNames([...names].filter((n) => !stillHere.has(n)));
  return { remaining, inventory };
}

/**
 * One named mirror, deleted and read back. `complete`, because the question is about one name and both witnesses
 * were asked. Only its own registry record is dropped, and only once it is gone.
 */
async function clearOneMirror(f: IDBFactory, name: string, mayDelete: () => boolean = () => true): Promise<WipeVerdict> {
  if (!mayDelete()) return { remaining: [name], inventory: "partial" };
  let here = (await deleteDatabase(f, name)) !== "deleted";
  if (typeof f.databases === "function") {
    try {
      if ((await listDatabases(f)).some((i) => i.name === name)) here = true;
    } catch {
      /* the delete's outcome stands */
    }
  }
  if (!here && mayDelete()) forgetMirrorNames([name]);
  return { remaining: here ? [name] : [], inventory: "complete" };
}

/**
 * Has this origin opened `owner`'s mirror? Read from the registry, synchronously. `false` where storage cannot be
 * read.
 */
export function holdsMirrorOf(owner: string): boolean {
  try {
    return globalThis.localStorage?.getItem(`${MIRROR_REGISTRY_PREFIX}${mirrorDbName(owner)}`) != null;
  } catch {
    return false;
  }
}

async function scrubCalendarDatabase(db: IDBDatabase): Promise<string[]> {
  const changed: string[] = [];
  const tx = db.transaction([ENTITIES, META], "readwrite");
  const entities = tx.objectStore(ENTITIES);
  const meta = tx.objectStore(META);
  if (await requestDone(meta.get(CALENDAR_ONLY_KEY)) !== true) {
    for (const key of await requestDone(entities.getAllKeys())) {
      const type = String(key).split(":", 1)[0]!;
      if (!isCalendarQueueType(type) && !isCalendarOnlySyncType(type)) {
        entities.delete(key);
        changed.push(String(key));
        continue;
      }
      if (type === "calendar" || type === CALENDAR_SETTLEMENT_TYPE) continue;
      const row = await requestDone(entities.get(key)) as MirrorRecord;
      if (row.entity === null) continue;
      if (type === "settings") {
        const { accountId, calendarEnabledAt } = row.entity as { accountId?: unknown; calendarEnabledAt?: unknown };
        entities.put({ ...row, entity: { accountId, calendarEnabledAt } }, key);
      } else if (type === "calendar_connection") {
        entities.put({ ...row, entity: { ...(row.entity as object), grantMailboxId: null } }, key);
      } else if (type === "calendar_event") {
        entities.put({ ...row, entity: withoutCalendarMailLinks(row.entity as CalendarEventRecord) }, key);
      } else if (type === CALENDAR_OUTBOX_TYPE) {
        const entity = row.entity as { act?: CalendarAct | CalendarProposalAct };
        const act = entity.act;
        if (act?.kind === "calendar_event_propose") {
          const { recordId, base, occurrence, start, end } = act;
          const time = ({ kind, value, zone }: typeof start) => ({ kind, value, ...(zone && { zone }) });
          const proposal = { kind: act.kind, recordId, base, occurrence, start: time(start), end: time(end) };
          entities.put({ ...row, entity: { ...entity, act: proposal, needsReview: true } }, key);
          changed.push(String(key));
        } else if (act?.kind === "calendar_proposal_keep") {
          entities.delete(key);
          changed.push(String(key));
        } else if (act && act.kind !== "calendar_write_retry" && act.kind !== "calendar_write_dismiss") {
          entities.put({ ...row, entity: { ...entity, act: withoutCalendarMailLink(act) } }, key);
        }
      }
    }
    for (const key of await requestDone(meta.getAllKeys())) {
      if (key !== OWNER_KEY && key !== GEN_KEY) meta.delete(key);
    }
    meta.put(true, CALENDAR_ONLY_KEY);
    meta.put(true, CALENDAR_BOOTSTRAP_PENDING);
  }
  await commitWrite(tx);
  return changed;
}

async function markCalendarQueueImported(db: IDBDatabase): Promise<void> {
  const tx = db.transaction(META, "readwrite");
  tx.objectStore(META).put(true, CALENDAR_KEEPER_READY);
  await commitWrite(tx);
}

/** Upgrade all mirrors on the calendar page's origin, including the copies of inactive accounts. */
export async function prepareCalendarCopies(
  owner?: string, importQueue?: (scope: string, rows: readonly MirrorRecord[]) => Promise<boolean>,
  erasedScopes: readonly string[] = [],
): Promise<void> {
  const active = owner === undefined ? undefined : mirrorDbName(owner);
  const erased = new Set(erasedScopes.map(mirrorDbName));
  // Erased mirrors have no queue to save. The caller still needs the native read-back of the shared clear.
  for (const name of erased) await clearOneMirror(indexedDB, name);
  const names = new Set<string>(registry());
  if (active !== undefined) names.add(active);
  if (typeof indexedDB.databases === "function") {
    for (const { name } of await listDatabases(indexedDB)) {
      if (name?.startsWith(MIRROR_DB_PREFIX)) names.add(name);
    }
  }
  for (const name of names) {
    if (erased.has(name)) continue;
    const store = new IndexedDbMirrorStore(name === active ? { owner } : { dbName: name });
    try {
      await store.prepareCalendarOnly();
      const scope = name.slice(MIRROR_DB_PREFIX.length + 1);
      if (importQueue && (owner === undefined || scope === owner) && /^p[0-9a-f]{32}$/.test(scope)) {
        await store.importCalendarQueue((rows) => importQueue(scope, rows));
      }
    } finally {
      store.close();
    }
  }
}

/**
 * The mirror in IndexedDB.
 * - `entities`: "type:id" to the record. Tombstones are kept, they carry the seq guard that makes replays converge.
 * - `meta`: key to value; the /sync cursor is at "cursor".
 *
 * Each page is written in one transaction over both stores, so the cursor never stands ahead of its page.
 */
export class IndexedDbMirrorStore extends BaseMirrorStore {
  async prepareCalendarOnly(): Promise<void> {
    const changed = await scrubCalendarDatabase(await this.open());
    if (changed.length > 0) this.noticeOutbox(changed);
  }

  async importCalendarQueue(keep: (rows: readonly MirrorRecord[]) => Promise<boolean>): Promise<void> {
    const db = await this.open();
    const read = db.transaction([ENTITIES, META], "readonly");
    const imported = await requestDone(read.objectStore(META).get(CALENDAR_KEEPER_READY)) === true;
    const rows = imported ? [] : await carriedOnDisk(read.objectStore(ENTITIES));
    await txDone(read);
    if (imported) return;
    const calendarRows = rows.filter((row) => isCalendarQueueType(row.type) && row.entity !== null);
    if (calendarRows.length > 0 && !(await keep(calendarRows))) throw new Error("calendar keeper refused the existing queue");
    await markCalendarQueueImported(db);
  }

  private readonly calendarOnly: boolean;
  private readonly dbName: string;
  private readonly owner: string | null;
  private readonly factory: IDBFactory | undefined;
  private db: IDBDatabase | null = null;
  // A denied first open permits a live mirror only. Local transactions must still
  // reject so the outbox never promises a durable send on a memory-only page.
  private denied: DOMException | null = null;
  /**
   * The {@link GEN_KEY} value last seen on disk, which every write is fenced against. Refreshed by `open()`,
   * `load()` and this store's own `wipe()`.
   */
  private generation = 0;
  /** The {@link WRITER_KEY} this store left or read last, and whether another tab has written since it read the copy. */
  private lastWrite: unknown = undefined;
  private notAlone = false;
  private resident = new Set<string>();
  private residentGeneration = 0;
  bodyValuesRead = 0;
  private noteBodyValue(): void {
    if (++this.bodyValuesRead === 1 && typeof performance !== "undefined") performance.mark?.("ohmail.firstBodyValue");
  }
  bodiesAfterList?: Promise<void>;
  beforePrefetch?: (first: boolean) => Promise<void>;
  onBodiesHydrated?: () => void;

  deferBodies(usable: Promise<void>): void {
    if (!this.calendarOnly) this.bodiesAfterList = usable;
  }

  residentBody(id: string): boolean {
    return this.resident.has(id) && this.records.get(BODY_PREFIX + id)?.entity === LOCAL_LOADING;
  }

  parkBodies(ids: readonly string[]): void {
    if (this.fenced || this.residentGeneration !== this.generation) return;
    let moved = false;
    for (const id of ids) {
      const key = BODY_PREFIX + id;
      const record = this.records.get(key);
      if (this.pendingWrite(key) || record?.seq !== 0 || (record.entity as { state?: string } | null)?.state !== "ready") continue;
      this.resident.add(id);
      this.records.set(key, { ...record, entity: LOCAL_LOADING });
      moved = true;
    }
    if (moved) {
      this.ver++;
      this.stampTypes(["message_body"]);
    }
  }

  private mergeBody(id: string, value: unknown): void {
    if (!this.residentBody(id)) return;
    this.resident.delete(id);
    this.records.set(BODY_PREFIX + id, { type: "message_body", id, seq: 0, entity: value ?? null });
  }

  async loadResidentBody(id: string): Promise<void> {
    if (!this.residentBody(id)) return;
    const pending = this.resident;
    const body = await this.readPersistedLocal("message_body", id);
    if (pending !== this.resident || this.residentGeneration !== this.generation || this.fenced) return;
    this.mergeBody(id, body);
    this.ver++;
    this.stampTypes(["message_body"]);
  }

  protected override discardResidents():void {
    for(const id of this.resident) if(this.residentBody(id)) this.records.delete(BODY_PREFIX+id);
    this.resident = new Set();
  }

  visibleBodies?: () => string[];

  async loadResidentBodies(requested?: readonly string[]): Promise<void> {
    const pending = this.resident;
    // Direct opens use their own keyed read. Restore the visible window next.
    const ids = requested ?? [...new Set([...(this.visibleBodies?.() ?? []), ...pending])];
    const expected = this.residentGeneration;
    const width=requested ? ids.length : 50;
    for (let i = 0; i < ids.length; i += width) {
      if (i) await new Promise<void>(resolve=>setTimeout(resolve,0));
      if (pending!==this.resident || this.fenced || expected!==this.generation) return;
      const slice = ids.slice(i, i + width).filter(id => this.residentBody(id));
      if (!slice.length) continue;
      const db = await this.open();
      const tx = db.transaction([META, ENTITIES], "readonly");
      const meta = tx.objectStore(META);
      const entities = tx.objectStore(ENTITIES);
      const [owner, gen, rows] = await Promise.all([
        requestDone(meta.get(OWNER_KEY)), requestDone(meta.get(GEN_KEY)),
        Promise.all(slice.map(id => requestDone<MirrorRecord | undefined>(entities.get(BODY_PREFIX + id)))), txDone(tx),
      ]);
      if (this.fenced || pending !== this.resident || expected !== this.generation || generationOf(gen) !== expected ||
          (this.owner !== null && owner !== this.owner)) {
        throw new MirrorGenerationChanged(expected, generationOf(gen));
      }
      rows.forEach((row, index) => {
        if (row) this.noteBodyValue();
        this.mergeBody(slice[index], row?.seq === 0 ? row.entity : null);
      });
      this.ver++;
      this.stampTypes(["message_body"]);
    }
  }

  /**
   * This database was deleted under us (see `onversionchange`). Final: opening again would bring back the mail a
   * sign-out just removed.
   */
  private fenced = false;

  /**
   * The origin's wipe epoch when this instance was made. A later wipe binds it even though it was never open to be
   * told ({@link WIPE_EPOCH}).
   */
  private readonly bornEpoch = readEpoch();

  /** The other windows over this database — see {@link IndexedDbMirrorStore.noticeOutbox}. */
  private readonly bus: OutboxNoticeBus;

  constructor(opts: IndexedDbMirrorStoreOptions = {}) {
    super();
    this.calendarOnly = opts.calendarOnly === true;
    const owner = opts.owner?.trim();
    if (owner) {
      this.owner = owner;
      this.dbName = opts.dbName ?? mirrorDbName(owner);
    } else if (opts.dbName) {
      // The explicit-name escape hatch: fixtures and tooling, never an account's mail.
      this.owner = null;
      this.dbName = opts.dbName;
    } else {
      // There is no safe default for "whose mail is this". A shared default name once gave every account on a
      // browser the previous one's records.
      throw new Error(
        "IndexedDbMirrorStore requires `owner` (a server-verified account id) — an unowned mirror is shared between accounts on the same browser",
      );
    }
    try {
      this.factory = opts.factory ?? globalThis.indexedDB;
    } catch (err) {
      if (this.calendarOnly || !(err instanceof DOMException && err.name === "SecurityError")) throw err;
      this.denied = err;
      lost(MIRROR_STORE);
    }
    if (!this.factory && !this.denied) {
      throw new Error("IndexedDB is unavailable in this environment — use MemoryMirrorStore instead");
    }
    this.bus = new OutboxNoticeBus(outboxNoticeChannel(this.dbName), opts.notices);
  }

  private async open(): Promise<IDBDatabase> {
    // The origin-wide half of the fence, and the one that catches a FIRST open landing after a
    // wipe — see {@link WIPE_EPOCH}. Latched, so the answer cannot flicker back.
    if (readEpoch() !== this.bornEpoch) this.fenced = true;
    if (this.fenced) throw new Error(MIRROR_FENCED);
    if (!this.factory || this.denied) throw this.denied;
    if (this.db) return this.db;
    // Before the database exists: `open` creates it, and a name written only on success would be missing for the
    // failure that leaves one behind.
    rememberMirror(this.dbName);
    // See {@link REGISTRY_SINCE}: the one moment an origin can be observed to hold no mirror
    // other than the one about to exist. Not awaited — it decides nothing here.
    void anchorRegistry(this.factory, this.dbName);
    const req = this.factory.open(this.dbName, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(ENTITIES)) db.createObjectStore(ENTITIES);
      if (!db.objectStoreNames.contains(META)) db.createObjectStore(META);
    };
    const db = await requestDone(req as IDBRequest<IDBDatabase>);
    // Before the handle is published, so no record can be read, let alone drawn, before the owner is checked.
    await this.bindOwner(db);
    // After `bindOwner`, which wipes and bumps the counter for a foreign stamp.
    this.generation = await this.readGeneration(db);
    /**
     * Let go for a delete. `deleteDatabase` is blocked until every open connection closes, and the one in the way
     * is normally our own: sign-out and account erasure run in the page whose engine holds the mirror.
     */
    db.onversionchange = (ev) => {
      db.close();
      if (this.db === db) this.db = null;
      /**
       * And a delete fences this store for good. `newVersion === null` means the connection closed for a delete;
       * without the fence another tab's next drain would create the database again and write mail into a browser
       * its person was told is empty. `open()` refuses from now on, `load()` reads that as empty, and every write
       * throws. A signed-out tab recovers by reloading.
       */
      if ((ev as IDBVersionChangeEvent).newVersion === null) this.fenced = true;
    };
    this.db = db;
    return db;
  }

  /**
   * Claim this database for {@link owner}, or empty it first.
   * - No stamp: a database this build has never opened. Claim it.
   * - Another account's stamp: should not happen, the account is in the name. Wipe, then claim; a refusal would
   *   leave the person without a way out, and a wipe costs only a new bootstrap.
   * - Our stamp: the ordinary case.
   */
  private async bindOwner(db: IDBDatabase): Promise<void> {
    if (this.owner === null) return;
    const read = db.transaction([META], "readonly");
    const stamped = await requestDone(read.objectStore(META).get(OWNER_KEY));
    await txDone(read);
    if (stamped === this.owner) return;

    const tx = db.transaction([ENTITIES, META], "readwrite");
    const meta = tx.objectStore(META);
    // The counter is read before the clear and carried on. Reset to 0, it could match a stale store's baseline
    // again by chance.
    const gen = generationOf(await requestDone(meta.get(GEN_KEY)));
    if (stamped !== undefined) {
      tx.objectStore(ENTITIES).clear();
      meta.clear();
      // A FOREIGN CLAIM EMPTIES THIS DATABASE, so it is a wipe and owes the bump. Any other
      // connection still open on it must be fenced exactly as it is after a `410`.
      meta.put(gen + 1, GEN_KEY);
    } else {
      meta.put(gen, GEN_KEY);
    }
    meta.put(this.owner, OWNER_KEY);
    await commitWrite(tx);
    if (stamped !== undefined) this.bus.post({ t: "changed" });
  }

  /** The database's current generation, 0 when it has never been stamped. */
  private async readGeneration(db: IDBDatabase): Promise<number> {
    const tx = db.transaction([META], "readonly");
    const raw = await requestDone(tx.objectStore(META).get(GEN_KEY));
    await txDone(tx);
    return generationOf(raw);
  }

  protected async readPersisted(): Promise<void> {
    this.resident = new Set();
    if (readEpoch() !== this.bornEpoch) this.fenced = true;
    // A fenced store reads as empty and does not throw: a page that lingers after a wipe must not fail, and this
    // browser really holds nothing.
    if (this.fenced) {
      this.records.clear();
      this.meta.clear();
      this.highSeq = 0;
      this.ver++; // hydration is a change: any per-version cache over the records is stale
      return;
    }
    if (this.denied) return;
    let db: IDBDatabase;
    try {
      db = await this.open();
    } catch (err) {
      if (this.calendarOnly || this.ver !== 0 || !(err instanceof DOMException) ||
          (err.name !== "SecurityError" && err.name !== "QuotaExceededError")) throw err;
      this.denied = err;
      lost(MIRROR_STORE);
      return;
    }
    const tx = db.transaction([ENTITIES, META], "readonly");

    const entities = tx.objectStore(ENTITIES);
    let entityKeys: IDBValidKey[];
    let entityVals: unknown[];
    let metaKeys: IDBValidKey[];
    let metaVals: unknown[];
    let bodies: IDBValidKey[] = [];
    if (this.bodiesAfterList) {
      const last = BODY_PREFIX + "\uffff";
      const before = IDBKeyRange.upperBound(BODY_PREFIX, true);
      const after = IDBKeyRange.lowerBound(last, true);
      const [leftKeys, rightKeys, keys] = await Promise.all([
        requestDone(entities.getAllKeys(before)),
        requestDone(entities.getAllKeys(after)),
        requestDone(entities.getAllKeys(IDBKeyRange.bound(BODY_PREFIX, last))),
      ]);
      metaKeys = await requestDone(tx.objectStore(META).getAllKeys());
      metaVals = await requestDone(tx.objectStore(META).getAll());
      const [left, right] = await Promise.all([
        requestDone(entities.getAll(before)),
        requestDone(entities.getAll(after)),
      ]);
      entityKeys = leftKeys.concat(rightKeys);
      entityVals = left.concat(right);
      bodies = keys;
    } else {
      entityKeys = await requestDone(entities.getAllKeys());
      entityVals = await requestDone(entities.getAll());
      metaKeys = await requestDone(tx.objectStore(META).getAllKeys());
      metaVals = await requestDone(tx.objectStore(META).getAll());
    }
    await txDone(tx);

    this.records.clear();
    this.meta.clear();
    this.highSeq = 0;
    for (let i = 0; i < entityKeys.length; i++) {
      const rec = entityVals[i] as MirrorRecord;
      this.records.set(String(entityKeys[i]), rec);
      if (rec.seq > this.highSeq) this.highSeq = rec.seq;
    }
    for (let i = 0; i < metaKeys.length; i++) {
      this.meta.set(String(metaKeys[i]), metaVals[i]);
    }
    this.ver++; // hydration replaced the records wholesale — see the base store's type buckets

    this.cursor = (this.meta.get(CURSOR_KEY) as Cursor | undefined) ?? "0";
    this.meta.delete(CURSOR_KEY);
    // The stamp and the counter are this store's own and must not reach `getMeta`. A hydration sees the disk
    // afresh, so the write baseline is read again here.
    this.meta.delete(OWNER_KEY);
    this.generation = generationOf(this.meta.get(GEN_KEY));
    this.meta.delete(GEN_KEY);
    this.lastWrite = this.meta.get(WRITER_KEY);
    this.notAlone = false;
    this.meta.delete(WRITER_KEY);
    this.residentGeneration = this.generation;
    for (const key of bodies) {
      const id = String(key).slice(BODY_PREFIX.length);
      this.resident.add(id);
      this.records.set(String(key), {type: "message_body", id, seq: 0, entity: LOCAL_LOADING});
    }
    this.ver++;
    if (this.meta.delete(RETIRED_START_VIEW)) {
      try {
        const cleanup = db.transaction(META, "readwrite");
        cleanup.objectStore(META).delete(RETIRED_START_VIEW);
        await txDone(cleanup);
      } catch {
        // Retry on the next load without blocking access to the local copy.
      }
    }
  }

  sharedDiskName(): string {
    return this.dbName;
  }

  async readPersistedLocal<T>(type: string, id: string): Promise<T | undefined> {
    const db = await this.open();
    const tx = db.transaction([ENTITIES, META], "readonly");
    const meta = tx.objectStore(META);
    const body = type === "message_body" && (this.bodiesAfterList || this.residentBody(id));
    const [owner, record, gen] = await Promise.all([
      requestDone(meta.get(OWNER_KEY)),
      requestDone<MirrorRecord | undefined>(tx.objectStore(ENTITIES).get(`${type}:${id}`)),
      body ? requestDone(meta.get(GEN_KEY)) : undefined,
    ]);
    await txDone(tx);
    if (body) {
      if (record) this.noteBodyValue();
      if (generationOf(gen) !== this.residentGeneration) throw new MirrorGenerationChanged(this.residentGeneration, generationOf(gen));
    }
    if (this.owner !== null && owner !== this.owner) throw new Error("Mirror owner changed");
    return record?.seq === 0 ? (record.entity ?? undefined) as T | undefined : undefined;
  }

  outboxNotices(): OutboxNotices | null {
    return this.bus.notices();
  }

  /**
   * Every write that touched an outbox row says so once it has committed, so the other windows read the outbox
   * again: a row they do not know is a send they cannot see.
   */
  private noticeOutbox(keys: Iterable<string>): void {
    this.bus.changed(keys);
  }

  protected async readOutboxRange(): Promise<MirrorRecord[] | null> {
    const KeyRange = (globalThis as { IDBKeyRange?: typeof IDBKeyRange }).IDBKeyRange;
    if (KeyRange === undefined || this.fenced) return null;
    const db = await this.open();
    const tx = db.transaction([ENTITIES], "readonly");
    const out: MirrorRecord[] = [];
    for (const range of outboxRanges(KeyRange)) {
      out.push(...await requestDone(tx.objectStore(ENTITIES).getAll(range)) as MirrorRecord[]);
    }
    await txDone(tx);
    return out.filter((r) => r.entity !== null);
  }

  protected async readCalendarOutboxRange(now: number): Promise<MirrorRecord[] | null> {
    if (typeof IDBKeyRange === "undefined" || this.fenced) return null;
    const db = await this.open();
    const tx = db.transaction([ENTITIES], "readwrite");
    const entities = tx.objectStore(ENTITIES);
    const rows: MirrorRecord[] = [];
    for (const type of [CALENDAR_OUTBOX_TYPE, CALENDAR_SETTLEMENT_TYPE]) {
      const prefix = `${type}:`;
      const stored = await requestDone(entities.getAll(IDBKeyRange.bound(prefix, `${prefix}\uffff`))) as MirrorRecord[];
      for (const row of stored) {
        if (type === CALENDAR_SETTLEMENT_TYPE && calendarSettlementExpiry(row.entity) <= now) {
          entities.delete(`${type}:${row.id}`);
        } else if (row.entity !== null) rows.push(row);
      }
    }
    await txDone(tx);
    return rows;
  }

  protected async decideCalendarOnDisk(
    id: string, decide: CalendarDecision, receipt?: CalendarSettlement,
  ): Promise<{ changed: boolean; rec: MirrorRecord | null }> {
    // One native shell page per scope. The base transaction writes through the keeper.
    if (this.calendarOnly) return super.decideCalendarOnDisk(id, decide, receipt);
    const db = await this.open();
    const tx = db.transaction([ENTITIES, META], "readwrite");
    const entities = tx.objectStore(ENTITIES);
    await this.checkGeneration(tx);
    const key = `${CALENDAR_OUTBOX_TYPE}:${id}`;
    const prefix = `${CALENDAR_OUTBOX_TYPE}:`;
    const rows = typeof decide === "function" ? []
      : await requestDone(entities.getAll(IDBKeyRange.bound(prefix, `${prefix}\uffff`))) as MirrorRecord[];
    const prior = typeof decide === "function" ? await requestDone(entities.get(key)) as MirrorRecord | undefined
      : rows.find((row) => row.id === id);
    const next = typeof decide === "function" ? decide(prior?.entity ?? null) : decide.claim(rows);
    const rec: MirrorRecord | null = next === undefined ? prior ?? null
      : next === null ? null : { type: CALENDAR_OUTBOX_TYPE, id, seq: 0, entity: next };
    if (next === null) {
      if (receipt !== undefined) {
        const type = CALENDAR_SETTLEMENT_TYPE;
        entities.put({ type, id, seq: 0, entity: receipt }, `${type}:${id}`);
      }
      entities.delete(key);
    }
    else if (next !== undefined) entities.put(rec, key);
    await commitWrite(tx);
    if (next === null) this.noticeOutbox([key]);
    return { changed: next !== undefined, rec };
  }

  private async checkGeneration(tx: IDBTransaction): Promise<void> {
    const found = generationOf(await requestDone(tx.objectStore(META).get(GEN_KEY)));
    if (found !== this.generation) {
      const expected = this.generation;
      this.generation = found;
      try { tx.abort(); } catch { /* already settled */ }
      throw new MirrorGenerationChanged(expected, found);
    }
  }

  /** The compare-and-set behind {@link BaseMirrorStore.decideOutboxRow}, under the generation fence. */
  protected async decideOnDisk(id: string, act: OutboxRowAct): Promise<{ verdict: OutboxRowVerdict; rec: MirrorRecord | null }> {
    const db = await this.open();
    const tx = db.transaction([ENTITIES, META], "readwrite");
    const entities = tx.objectStore(ENTITIES);
    await this.checkGeneration(tx);
    const key = `${OUTBOX_TYPE}:${id}`;
    const rec = await requestDone(entities.get(key)) as MirrorRecord | undefined;
    const { verdict, next } = decideOutboxRow(rec?.entity ?? null, act);
    const written: MirrorRecord | null = next === null || rec === undefined ? null : { ...rec, entity: next };
    if (written !== null) entities.put(written, key);
    await commitWrite(tx);
    if (written !== null) this.noticeOutbox([key]);
    return { verdict, rec: written };
  }

  /**
   * The disk's half of {@link BaseMirrorStore.adoptOrphanedOutbox}: the outbox's rows are read and stamped inside
   * one write transaction under the fence, so of two tabs the second sees the first's stamp. A key range, never the
   * whole store.
   */
  protected async adoptOrphans(
    me: string, live: ReadonlySet<string>, exclude: ReadonlySet<string>,
  ): Promise<MirrorRecord[]> {
    // The key range is the browser's; an environment without one adopts nothing rather than walk the store.
    const KeyRange = (globalThis as { IDBKeyRange?: typeof IDBKeyRange }).IDBKeyRange;
    if (KeyRange === undefined) return [];
    const db = await this.open();
    const tx = db.transaction([ENTITIES, META], "readwrite");
    const entities = tx.objectStore(ENTITIES);
    const meta = tx.objectStore(META);
    const found = generationOf(await requestDone(meta.get(GEN_KEY)));
    if (found !== this.generation) {
      // `persist`'s answer to the same fence: adopt the new baseline and say so; the caller re-reads.
      const expected = this.generation;
      this.generation = found;
      try { tx.abort(); } catch { /* already settled */ }
      throw new MirrorGenerationChanged(expected, found);
    }
    const range = KeyRange.bound(`${OUTBOX_TYPE}:`, `${OUTBOX_TYPE}:\uffff`);
    const rows = await requestDone(entities.getAll(range)) as MirrorRecord[];
    const taken: MirrorRecord[] = [];
    for (const rec of rows) {
      const owner = (rec.entity as { owner?: unknown } | null)?.owner;
      if (typeof owner !== "string" || owner === me || live.has(owner) || exclude.has(rec.id)) continue;
      const next: MirrorRecord = { ...rec, entity: { ...(rec.entity as object), owner: me } };
      entities.put(next, `${rec.type}:${rec.id}`);
      taken.push(next);
    }
    await commitWrite(tx);
    this.noticeOutbox(taken.map((r) => `${r.type}:${r.id}`));
    return taken;
  }

  protected async persist(
    dirty: MirrorRecord[],
    cursor: Cursor | null,
    metaEntries: Array<[string, unknown]>,
  ): Promise<void> {
    if (this.denied && !this.fenced && readEpoch() === this.bornEpoch) return;
    if (dirty.length === 0 && cursor === null && metaEntries.length === 0) return;
    const db = await this.open();
    const tx = db.transaction([ENTITIES, META], "readwrite");
    const entities = tx.objectStore(ENTITIES);
    const meta = tx.objectStore(META);
    // The fence, read inside the transaction ({@link GEN_KEY}). Awaiting a request keeps an IndexedDB transaction
    // open, so the puts below are still part of it, and the abort on a mismatch keeps all of them off the disk.
    const found = generationOf(await requestDone(meta.get(GEN_KEY)));
    if (found !== this.generation) {
      const expected = this.generation;
      // Take the new baseline before throwing: the recovery writes onto it at once and would otherwise be fenced
      // itself.
      this.generation = found;
      // Not awaited: the outcome is decided, and an abort event that never came would hang this.
      try { tx.abort(); } catch { /* already settled */ }
      throw new MirrorGenerationChanged(expected, found);
    }
    /* A row another tab wrote later stays: this page may have been on its way since before it. The cursor on disk can
       already stand past that row, and the server would not send it again. */
    const newer = await this.writtenLaterElsewhere(entities, meta, dirty);
    for (const rec of dirty) if (!newer.has(rec)) entities.put(rec, `${rec.type}:${rec.id}`);
    for (const rec of newer.values()) await forgetBusyDetailOnDisk(entities, rec);
    if (cursor !== null) meta.put(cursor, CURSOR_KEY);
    for (const [k, v] of metaEntries) meta.put(v, k);
    await commitWrite(tx);
    this.noticeOutbox(dirty.map((r) => `${r.type}:${r.id}`));
  }

  /** The rows of `dirty` the disk holds in a later version, each with that version. Read only beside another tab. */
  private async writtenLaterElsewhere(
    entities: IDBObjectStore, meta: IDBObjectStore, dirty: readonly MirrorRecord[],
  ): Promise<ReadonlyMap<MirrorRecord, MirrorRecord>> {
    const later = new Map<MirrorRecord, MirrorRecord>();
    const served = dirty.filter((rec) => rec.seq > 0);
    if (served.length === 0) return later;
    if (await requestDone(meta.get(WRITER_KEY)) !== this.lastWrite) this.notAlone = true;
    this.lastWrite = Math.random().toString(36).slice(2);
    meta.put(this.lastWrite, WRITER_KEY);
    if (!this.notAlone) return later;
    const standing = await Promise.all(served.map((rec) =>
      requestDone(entities.get(`${rec.type}:${rec.id}`)) as Promise<MirrorRecord | undefined>));
    served.forEach((rec, at) => {
      const there = standing[at];
      if (there !== undefined && there.seq > rec.seq) later.set(rec, there);
    });
    return later;
  }

  /**
   * The disk's half of {@link BaseMirrorStore.prune}: a real delete, in one transaction over `entities` alone, so
   * it cannot touch the cursor in `meta`. An abort brings the rows back at the next `load()`, and the next pass
   * removes them again.
   */
  protected async purge(keys: string[]): Promise<void> {
    if (keys.length === 0) return;
    const db = await this.open();
    const tx = db.transaction([ENTITIES], "readwrite");
    const entities = tx.objectStore(ENTITIES);
    for (const key of keys) entities.delete(key);
    await commitWrite(tx);
    this.noticeOutbox(keys);
  }

  /**
   * The outbox's puts and deletes in one transaction (`MirrorStore.commitLocal`), with the fence read inside as in
   * `persist`. `META` is open only to read the stamp; no cursor is written. A process that dies half-way and an
   * abort are the same to IndexedDB: nothing reached the disk.
   */
  protected async transact(puts: MirrorRecord[], deletes: string[]): Promise<void> {
    if (puts.length === 0 && deletes.length === 0) return;
    const db = await this.open();
    const tx = db.transaction([ENTITIES, META], "readwrite");
    const entities = tx.objectStore(ENTITIES);
    const meta = tx.objectStore(META);

    const found = generationOf(await requestDone(meta.get(GEN_KEY)));
    if (found !== this.generation) {
      const expected = this.generation;
      this.generation = found;
      try { tx.abort(); } catch { /* already settled */ }
      throw new MirrorGenerationChanged(expected, found);
    }
    /* A withdrawn mark, its debt and the wire fact are never written over (`carriedOutboxMarks`): another window's
       Cancel has won, and no later put takes it back. */
    for (const rec of puts) {
      const entity = rec.entity as Record<string, unknown> | null;
      if (rec.type !== OUTBOX_TYPE || entity === null || typeof entity !== "object") continue;
      const prior = await requestDone(entities.get(`${rec.type}:${rec.id}`)) as MirrorRecord | undefined;
      const carried = carriedOutboxMarks(entity, prior?.entity ?? null);
      if (carried !== null) rec.entity = carried;
    }
    for (const rec of puts) entities.put(rec, `${rec.type}:${rec.id}`);
    for (const key of deletes) entities.delete(key);
    await commitWrite(tx);
    for (const key of deletes) if (key.startsWith(BODY_PREFIX)) this.resident.delete(key.slice(BODY_PREFIX.length));
    for (const put of puts) if (put.type === "message_body") this.resident.delete(put.id);
    this.noticeOutbox([...puts.map((r) => `${r.type}:${r.id}`), ...deletes]);
  }

  /**
   * The carried rows survive the clear inside this transaction, so there is no moment without them. They are read
   * here, not remembered by the caller: other tabs write to this database too, and only the transaction that
   * empties it sees them all ({@link wipeKeepUnion}).
   */
  protected async wipe(keep: MirrorRecord[] = []): Promise<void> {
    this.resident.clear();
    if (this.denied) return;
    const db = await this.open();
    const tx = db.transaction([ENTITIES, META], "readwrite");
    const meta = tx.objectStore(META);
    // Read before the clear takes it — see `bindOwner` for why the counter must not reset.
    const gen = generationOf(await requestDone(meta.get(GEN_KEY)));
    const entities = tx.objectStore(ENTITIES);
    const onDisk = await carriedOnDisk(entities);
    entities.clear();
    // The clear below takes the mark too, and an emptied disk holds nothing later than what comes next.
    this.lastWrite = undefined;
    this.notAlone = false;
    // Straight back in, before this transaction commits.
    for (const rec of wipeKeepUnion(onDisk, keep.filter((rec) => !isCalendarQueueType(rec.type)))) entities.put(rec, `${rec.type}:${rec.id}`);
    meta.clear();
    // The clear took the stamp too. Written again in the same transaction, or the next account to open this empty
    // database could claim it.
    if (this.owner !== null) meta.put(this.owner, OWNER_KEY);
    if (this.calendarOnly) {
      meta.put(true, CALENDAR_ONLY_KEY);
      meta.put(true, CALENDAR_KEEPER_READY);
    }
    // The bump that fences every other connection. This instance moves its own baseline along.
    const next = gen + 1;
    meta.put(next, GEN_KEY);
    await commitWrite(tx);
    this.generation = next;
    this.noticeOutbox([...onDisk, ...keep].map((r) => `${r.type}:${r.id}`));
  }

  close(): void {
    this.db?.close();
    this.db = null;
    this.bus.close();
  }
}

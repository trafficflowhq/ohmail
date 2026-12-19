import { calendarSettlementExpiry, type CalendarSettlement } from "./calendar-receipts.js";
import { withoutCalendarMailLink, withoutCalendarMailLinks } from "@trafficflow/core/calendar-privacy";
import type { CalendarAct, CalendarEventRecord, CalendarProposalAct, Cursor } from "@ohmail/wire";
import type { MirrorRecord } from "./apply.js";
import {
  durableIdbCommit,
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
 * WHICH STORE LOST A WRITE, for the notice's log line. The mirror's stable label and not the
 * database NAME: the name carries the account id, and a `window` event anything on the page can
 * hear is the wrong place to spell one when two accounts' mirrors fail for the same reasons.
 */
const MIRROR_STORE = "idb:ohmail-mirror";

const ENTITIES = "entities";
const META = "meta";
const CURSOR_KEY = "cursor";
const CALENDAR_ONLY_KEY = "__calendarOnly";

/**
 * Where the mirror records WHOSE mail it is holding. Read before anything is hydrated.
 *
 * The `__` prefix keeps it out of the application's own meta namespace, and `load()`
 * strips it the same way it strips the cursor, so `getMeta` can never hand that value back
 * to a selector as though it were product state.
 */
const OWNER_KEY = "__owner";

/**
 * The cross-tab wipe fence: no store may write against a baseline another
 * tab has emptied. A counter bumped, inside the emptying transaction, by
 * every write that empties this database (wipe, the foreign-owner clear in
 * `bindOwner`); `persist` re-reads it inside its own write transaction and
 * refuses a stale one. Inside, not before: a 410 in one tab wipes under the
 * others, and IndexedDB serializes readwrite transactions, so the
 * in-transaction read is the only observation the write is guaranteed
 * consistent with. Like {@link OWNER_KEY}, `load()` strips it.
 */
const GEN_KEY = "__gen";
const START_VIEW = "__startView";
const BODY_PREFIX = "message_body:";
const LOCAL_LOADING = Object.freeze({ state: "loading" });
type ViewStamp = { scope: string; locale: string };

function invalidatesView(rec: MirrorRecord): boolean {
  return rec.type === "message" && rec.entity === null;
}

/** The prefix every account-scoped mirror database name starts with. */
export const MIRROR_DB_PREFIX = "ohmail-mirror";

/**
 * THE DATABASE NAME THAT MUST NEVER BE USED AGAIN.
 *
 * Every build before this repair opened exactly this name, for every account, on every
 * browser. {@link purgeLegacyMirror} deletes it; it is never opened.
 */
export const LEGACY_MIRROR_DB = "ohmail-mirror";

/**
 * The database that holds `owner`'s mirror and no one else's.
 *
 * The account id is a server-issued opaque identifier and is not a secret from the origin
 * that is already holding the account's mail — it is in memory in this tab either way. It
 * is used verbatim rather than hashed so that a human looking at the browser's storage
 * inspector during a support call can tell whose mirror is whose.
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
 * SETTLE A WRITE TRANSACTION THROUGH THE DOOR, AND STILL FAIL LOUDLY.
 *
 * The door raises the once-per-session notice for a commit that did not land — a quota refusal,
 * a closing connection, an explicit `abort()` — which is what this file had no way to say before.
 * It then throws, exactly as `txDone` did, because the recovery above (`BaseMirrorStore`'s
 * re-persist, the engine's queue) is what keeps the records; a verdict swallowed here would be
 * the same silence one layer down.
 */
async function commitWrite(tx: IDBTransaction): Promise<void> {
  if (await durableIdbCommit(tx, MIRROR_STORE) === "stored") return;
  throw tx.error ?? new Error("IndexedDB transaction aborted");
}

/** Preview-only commits cannot touch entities or the outbox. Undefined refuses the write. */
async function updateStartView(
  db: IDBDatabase,
  owner: string,
  next: (generation: number) => object | null | undefined,
): Promise<boolean> {
  const tx = db.transaction(META, "readwrite");
  const meta = tx.objectStore(META);
  const [account, gen] = await Promise.all([requestDone(meta.get(OWNER_KEY)), requestDone(meta.get(GEN_KEY))]);
  const value = account === owner ? next(generationOf(gen)) : undefined;
  if (value === null) meta.delete(START_VIEW);
  else if (value !== undefined) meta.put(value, START_VIEW);
  await commitWrite(tx);
  return value !== undefined;
}

/**
 * The carried rows THIS DATABASE holds — {@link wipeKeepUnion}'s disk half, read on the caller's
 * open transaction so the answer belongs to the same serialized moment as the clear. Keys first
 * and then only the rows whose key could carry ({@link keyMayCarry}): a `getAll` here would
 * materialise a whole mailbox — a second copy of one that is already in memory — to rescue an
 * outbox of a handful of rows.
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
   * THE ACCOUNT THIS MIRROR BELONGS TO — a server-verified account id, never a client guess. Required unless {@link
   * IndexedDbMirrorStoreOptions.dbName} is given. It does two separate jobs and both are load-bearing:
   * 1. it NAMES the database ({@link mirrorDbName}), so two accounts on one browser open two different databases
   *   and can never see each other's cursor or records;
   * 2. it is STAMPED inside the database and checked on every open, so a database whose name says one account and
   *   whose contents were written by another is wiped rather than read.
   * (2) is not redundant with (1). A name is a convention; the stamp is what makes the guarantee survive a future
   * change to the naming scheme, a restored profile, or a database somebody opened by hand.
   */
  owner?: string;
  /**
   * Database name, overriding {@link IndexedDbMirrorStoreOptions.owner}'s derivation.
   *
   * FOR TESTS AND TOOLS. Passing this without an `owner` opts out of the ownership stamp
   * entirely, which is correct for a fixture database in `fake-indexeddb` and wrong for
   * anything a real account's mail lands in — `apps/webapp` never passes it.
   */
  dbName?: string;
  /** Injectable factory — `fake-indexeddb`'s IDBFactory in tests, else global. */
  factory?: IDBFactory;
  /** The notice channel's maker — the browser's `BroadcastChannel` unless a test hands one in. */
  notices?: (name: string) => NoticeChannel | null;
}

/**
 * Delete a mirror database, and SAY WHICH OF THE THREE THINGS HAPPENED.
 *
 * This used to answer `Promise<void>` for all three, with the reasoning that "the caller is
 * doing hygiene, not enforcing an invariant". One of its two callers is `signOut`, and there
 * hygiene is exactly the invariant: `onblocked` fires when ANOTHER TAB still holds the mirror
 * open, the delete then does not happen, and resolving quietly turned "your mail is off this
 * browser" into a sentence nobody had checked. A blocked delete settles at once as `blocked`.
 */
type DeleteOutcome = "deleted" | "blocked" | "error";

/**
 * How long a delete or a `databases()` read may go unanswered. A blocked delete stays queued
 * until the connection holding the mirror closes, and a second delete of that name waits behind
 * it with no event at all: the second Sign out press awaited it for ever. Unanswered is still here.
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
 * Delete the pre-repair, un-owned mirror.
 *
 * Every account that signed in on a given browser before this change wrote into ONE
 * database called {@link LEGACY_MIRROR_DB}. Renaming forward is not enough on its own:
 * whatever the last account left there is still on disk, still readable by anything on
 * this origin, and still exactly the cross-account material the rename exists to prevent.
 * So it is deleted, once, the first time an owned mirror is constructed.
 */
export function purgeLegacyMirror(factory?: IDBFactory): Promise<void> {
  const f = factory ?? (typeof indexedDB !== "undefined" ? indexedDB : undefined);
  if (!f) return Promise.resolve();
  // Hygiene here really IS hygiene — a once-per-install cleanup with no promise attached to
  // it — so the outcome is discarded on purpose. `clearAllMirrors` is the one that reports.
  return deleteDatabase(f, LEGACY_MIRROR_DB).then(() => undefined);
}

/**
 * Every mirror name this origin has ever opened — the answer for a browser that will not enumerate its own databases.
 * `IDBFactory.databases()` is the only way to ask the browser what it holds and does not exist everywhere (Firefox
 * shipped it late; some privacy modes stub it away). Without it, `clearAllMirrors` could only delete the legacy name
 * and the caller's own mirror — then reported an empty survivor list ("this browser holds no mail") over an earlier
 * account's database it had never even named, breaking sign-out's promise that this browser forgets "including
 * whatever an earlier account left behind".
 */

/**
 * So the store writes its own name down when it opens one. `localStorage`, deliberately: the registry must be
 * readable when the databases cannot be listed, and a synchronous read is what a sign-out's last act can rely on. It
 * holds NAMES ONLY — the account id is already in the mirror's name and the `tf_owner` cookie beside it — and is
 * swept by the same sign-out that empties it. Failure here is silent by design: a private mode that refuses writes
 * leaves the registry empty, exactly the state this function had before it existed.
 */
export const MIRROR_REGISTRY_PREFIX = "ohmail.mirror.";

/**
 * THE ANCHOR — set once, on an origin observed to hold NO mirror before the registry did. Enumeration is trusted for
 * what it SHOWS and not for what it OMITS: a name the browser lists is there, a name it does not list is not evidence
 * of absence. That asymmetry is already why the read-back may only ADD — and it means a successful `databases()`
 * cannot, by itself, prove the inventory is COMPLETE. A database created before this build existed is exactly the one
 * a partial listing would leave out, and it is exactly the one an earlier account left behind. So completeness rests
 * on the registry instead, and the registry can only be authoritative if it has named every mirror this origin ever
 * made. That is provable in one moment and only one: the first time a mirror is opened on an origin the browser then
 * reports as holding no OTHER mirror. From there, every mirror is registry-named by construction.
 */

/**
 * A browser that already held mirrors when this shipped never gets the anchor, and its wipes report `partial` —
 * honestly, because on that browser they are. The cost falls exactly where the doubt is real.
 */
const REGISTRY_SINCE = `${MIRROR_REGISTRY_PREFIX}__since`;

/**
 * THE WIPE EPOCH — an origin-wide fence, because a per-database one has a hole. `versionchange` reaches CONNECTIONS.
 * A store instance that exists but has not opened yet gets nothing: tab B constructs its engine, tab A signs out and
 * deletes everything it can see, and then tab B's first `open()` — a moment later, after the final read-back —
 * CREATES the database again and starts writing mail into it, while tab A has already been told the browser is clean
 * and navigated away. Ordinary second-tab timing, and no amount of care inside the delete can see it, because at
 * delete time there is nothing to send an event to. So the fence is a value on the ORIGIN, not a property of a
 * connection. Every store captures it when it is CONSTRUCTED and refuses to open once it has moved: an instance that
 * predates a wipe is fenced whether or not its database existed when the wipe ran.
 */

/**
 * A store built afterwards captures the new value and works normally, which is what a fresh sign-in is.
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
  // Through the door, so a blocked jar is SAID rather than swallowed: there is no origin-wide
  // fence in that case, the wipe's own verdict already reports `partial`, and the reader now also
  // learns that this browser is keeping nothing.
  return durableSet(WIPE_EPOCH, String((Number.isFinite(now) ? now : 0) + 1), MIRROR_STORE);
}

/**
 * What a fenced store throws from every write path. Not a sentinel anyone branches on today —
 * it is a sentence a bug report can carry, and the reason a write does not vanish quietly.
 */
/**
 * What a wipe can honestly say. `remaining` is the mirror names still on this origin; `inventory`
 * is whether the question could be answered COMPLETELY at all — a browser with neither
 * `databases()` nor a usable registry can only report on the two names it already knew, and an
 * empty list from it is not a clean browser.
 */
export interface WipeVerdict {
  remaining: string[];
  inventory: "complete" | "partial";
}

export const MIRROR_FENCED =
  "this browser's copy of the mailbox was removed by a sign-out; reload the page";

/**
 * CAN THIS BROWSER'S INVENTORY BE TRUSTED TO BE COMPLETE? Two independent sources answer "what mirrors are on this
 * origin": `IDBFactory.databases()`, and the registry the store writes as it opens one. Where NEITHER is available
 * the delete set is just the legacy name plus the caller's own mirror — and an empty survivor list then means "the
 * two names I know about are gone", not "this browser holds no mail". Reporting that as a clean wipe is the precise
 * shape this whole function was changed to stop. A registry write is best-effort by design (a private mode refuses
 * storage), so an EMPTY registry cannot be told apart from a registry that was never writable. This probes the store
 * instead: if a round trip works, an empty registry is evidence; if it does not, the inventory is admitted as partial
 * and the caller must not claim a clean browser.
 */
function registryReadable(): boolean {
  // `durableProbe` and not `durableSet`: a probe's refusal IS the answer asked for, so it raises
  // no notice — the false it returns becomes `inventory: "partial"`, which is stricter than the
  // door's sentence. The round trip happens in the door, so this file touches no jar.
  return durableProbe(`${MIRROR_REGISTRY_PREFIX}__probe`);
}

/**
 * ONE KEY PER MIRROR, NOT ONE ARRAY OF THEM — and the difference is a lost database. The registry was a single JSON
 * array, read-modify-written on first open. `localStorage` is shared across every tab of the origin and offers no
 * atomic update, so two tabs first-opening different mirrors at once both read the same list and the second write
 * erases the first's name. That is ordinary multi-tab use, and it defeated the registry's ONE purpose: on a browser
 * without `databases()` the lost name is a database nothing can enumerate and nothing can name, so a later sign-out
 * deletes what it knows about and reports a clean browser over it. One key per name has no read-modify-write at all:
 * two tabs writing different names touch different keys, and two tabs writing the SAME name write the same bytes.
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
        // `__`-prefixed members are the registry's own bookkeeping, not mirror names. Without
        // this, {@link REGISTRY_SINCE} read as a database called `__since`: it joined the delete
        // set, and — the half that mattered — the sweep at the end removed it, so the anchor
        // could never survive the first wipe and no origin ever reached a `complete` verdict.
        if (name !== "" && !name.startsWith("__")) out.push(name);
      }
    }
  } catch {
    /* storage blocked — `registryReadable()` is what turns that into an honest verdict */
  }
  return out;
}

/**
 * Try to set {@link REGISTRY_SINCE}. Called from the store's open, fire-and-forget: it is an
 * observation about the origin, not a step in opening anything, and a browser that refuses to
 * answer simply leaves the anchor unset (which reads as `partial`, the safe direction).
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
 * Record a mirror name so a browser without `databases()` can still be told to forget it, and
 * SAY whether the record landed — a refused write leaves this database unnamed, which is what
 * `registryReadable()` turns into a `partial` verdict at the next wipe.
 */
export function rememberMirror(name: string): DurableWrite {
  return durableSet(`${MIRROR_REGISTRY_PREFIX}${name}`, "1", MIRROR_STORE);
}

/**
 * DROP THE REGISTRY RECORDS OF DATABASES THAT ARE GONE — the one storage write here that does
 * NOT go through the door, and the reason is the same one the web app's sign-out sweep gives.
 *
 * The caller has just deleted these databases and already reports their survival in
 * `WipeVerdict.remaining`: a record whose removal is refused names a database that is gone, and
 * costs the next wipe one delete of nothing. So a refusal loses no decision — and the door's
 * sentence ("this browser is not keeping your decisions between reloads") describes neither what
 * somebody signing out did nor what they lost.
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
 * Delete EVERY mirror on this origin — the sign-out / "this is not my computer" path — and answer with the names that
 * are STILL THERE. The delete set unions three sources: the legacy name, the caller's own mirror, and every name this
 * origin has opened ({@link rememberMirror}); `databases()` is still used where it exists — the only source that can
 * see a mirror written before the registry existed or by another tab. The return value is the point, and it used to
 * be `void`: an IndexedDB delete is BLOCKED — not failed, not queued — while any other connection holds the database
 * open, and `deleteDatabase` resolved on `onblocked` as though it had worked.
 */

/**
 * Our own page yields (the store's `onversionchange` closes its handle) but a second tab does not: sign out in tab A
 * with tab B on the mailbox, and the browser reported a clean sign-out while every message, thread and screener
 * decision stayed on disk. An empty `remaining` is the only thing that means "this browser holds no mirror" — and
 * only when `inventory` is `complete`. Anything else is the caller's to say out loud.
 */
export async function clearAllMirrors(
  owner?: string,
  factory?: IDBFactory,
  /**
   * `only: true` deletes `owner`'s mirror and NOTHING else — the erased-account door, where another
   * account's mirror on this origin is not the erasure's to take. The origin epoch does not move
   * either: it would fence every other account's live store. The named mirror's own connections
   * are fenced by the delete (`onversionchange`), and every other tab runs the same door.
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
  // THE EPOCH MOVES FIRST, before anything is enumerated or deleted. Every store instance that
  // existed a moment ago is now fenced, including ones that have not opened yet — which is the
  // race a per-connection `versionchange` cannot reach. See {@link WIPE_EPOCH}.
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
   * AND THEN READ BACK, because the delete's own answer is not the whole story: `blocked` is the one this exists for:
   * another tab of this origin still holds the mirror open, so the database is still on disk with the mail in it. But
   * a `deleted` is worth re-checking too where the browser can be asked, because between the delete and this read the
   * same other tab may have re-OPENED (and so recreated) the name. Where `databases()` does not exist (older Firefox,
   * some privacy modes) the delete's own outcome is the best evidence available and is used as such — an unavailable
   * enumeration must not be reported as a survival.
   */
  const stillHere = new Set(outcomes.filter(([, o]) => o !== "deleted").map(([n]) => n));
  /**
   * COMPLETENESS COMES FROM THE ANCHORED REGISTRY, NEVER FROM ENUMERATION.
   *
   * `enumerable` was standing in for it, and that was the same mistake one level up: a
   * `databases()` call that resolves may still omit a database created before this build, which
   * is precisely the earlier account's mirror this verdict exists to notice. Enumeration still
   * ADDS below — it is the only way to see a name the registry never learned — but it cannot
   * certify that there is nothing else. Only {@link REGISTRY_SINCE} can, and only because it is
   * written at the one moment the origin was observed to hold no mirror at all.
   */
  let inventory: WipeVerdict["inventory"] =
    registryReadable() && globalThis.localStorage?.getItem(REGISTRY_SINCE) !== null
      ? "complete"
      : "partial";
  if (enumerable) {
    try {
      const present = new Set((await listDatabases(f)).map((i) => i.name).filter((n): n is string => !!n));
      // ENUMERATION MAY ONLY ADD, NEVER CLEAR. This used to delete a name the second read did
      // not list, letting `databases()` outrank a direct `onblocked` — and it is the weaker
      // witness: implementations ship it stale or partial, so a name it omits is not evidence
      // the database is gone, while `onblocked` IS evidence the delete did not happen. That
      // handed `signOut` a clean `cleared: true` over a mirror another tab still held. The
      // read-back is therefore one-directional: it can only find a name the delete's own
      // outcome missed. The cost — over-reporting a `blocked` that completed a moment later —
      // is the safe direction: the copy says "close the other tab and press again", and
      // pressing again on a clean browser answers empty.

      // EVERY MIRROR THE BROWSER STILL ADMITS TO, not only the ones this call attempted.
      // Scoping the read-back to `outcomes` assumed the delete set was the whole inventory —
      // the assumption the first enumeration may have already broken. A listing partial on the
      // first call and complete on the second surfaces a mirror this call never tried to
      // delete (an earlier account's, older than the registry), and it would have been
      // reported absent because it was never attempted. A name the browser says is there is
      // there, whoever asked for it.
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
 * One named mirror, deleted and read back: the delete's own outcome, then `databases()` where it
 * exists (a name it still lists is still there). `complete` — the question is about ONE name, and
 * both witnesses were asked. Only that name's registry record is dropped, and only once it is gone.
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
 * Has this origin opened `owner`'s mirror? The registry record the store writes before it opens one
 * (`rememberMirror`), read synchronously. `false` for a jar that cannot be read.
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
 * The IndexedDB-backed mirror (brief §2: "apply them into a local store — IndexedDB for web"). Layout:
 * - object store `entities`: key "type:id" → MirrorRecord (tombstones INCLUDED — they carry the seq guard that
 *   makes replays converge);
 * - object store `meta`: key string → value; the /sync cursor lives at "cursor".
 * Every page is flushed in ONE readwrite transaction across both stores, so the cursor never persists ahead of its
 * page (contract §3.3 step 3).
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
  private readonly factory: IDBFactory;
  private db: IDBDatabase | null = null;
  /**
   * The {@link GEN_KEY} value this store last observed on disk — the baseline every write is
   * fenced against. Refreshed by `open()`, by `load()`, and by this store's own `wipe()`.
   */
  private generation = 0;
  /** Clear the preview even if access closed before a shell or engine mounted. */
  static async forgetStartView(owner: string): Promise<void> {
    if (typeof indexedDB === "undefined") return;
    const request = indexedDB.open(mirrorDbName(owner));
    request.onupgradeneeded = () => request.transaction?.abort();
    const db = await requestDone(request);
    try {
      await updateStartView(db, owner, () => null);
    } finally {
      db.close();
    }
  }

  private viewArmed = false;
  private viewPresent = false;

  armStartView(): void {
    if (!this.calendarOnly) this.viewArmed = true;
  }

  allowStartSave?: () => boolean;
  private trailing?: ReturnType<typeof setTimeout>;

  private resetView(): void {
    clearTimeout(this.trailing);
    this.trailing = undefined;
    this.viewEpoch++;
    this.lastWrite = -Infinity;
    this.lastView = "";
    this.viewPresent = false;
  }

  private invalidateView(meta: IDBObjectStore): void {
    this.resetView();
    meta.delete(START_VIEW);
  }

  private viewEpoch = 0;
  private lastView = "";
  private lastWrite = -Infinity;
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

  async readStartView<T>(stamp: ViewStamp, valid: (view: unknown) => boolean): Promise<T | null> {
    if (this.calendarOnly || !this.owner || this.fenced) return null;
    try {
      const db = await this.open();
      const tx = db.transaction(META, "readonly");
      const meta = tx.objectStore(META);
      const result = Promise.all([
        requestDone(meta.get(OWNER_KEY)), requestDone(meta.get(GEN_KEY)), requestDone(meta.get(START_VIEW)), txDone(tx),
      ]);
      // All three requests are known. Let the browser finish this transaction
      // without waiting for another task behind the much larger mirror read.
      tx.commit?.();
      const [owner, gen, view] = await result;
      if (this.fenced || owner !== this.owner || view?.owner !== owner || view.scope !== stamp.scope ||
          view.gen !== generationOf(gen) || view.v !== 1 || view.route !== "ohbox" ||
          view.locale !== stamp.locale || !Number.isFinite(view.savedAt) || view.savedAt > Date.now() ||
          Date.now() - view.savedAt > 7 * 86400000 || !valid(view)) return null;
      return view as T;
    } catch {
      return null;
    }
  }

  async writeStartView(stamp: ViewStamp, value: object | null, leaving = false): Promise<boolean> {
    if (this.calendarOnly || !this.owner || this.fenced) return false;
    if (value && this.allowStartSave && !this.allowStartSave()) return false;
    if (!value) this.resetView();
    clearTimeout(this.trailing);
    this.trailing = undefined;
    const now = Date.now();
    const epoch = this.viewEpoch;
    const content = value && JSON.stringify([stamp, value]);
    if (content && content === this.lastView) return false;
    const remaining = this.lastWrite + 2000 - now;
    if (content && !leaving && remaining > 0) {
      this.trailing = setTimeout(() => { void this.writeStartView(stamp, value); }, Math.min(2000, remaining));
      return false;
    }
    try {
      const owner = this.owner;
      const db = await this.open();
      const expected = this.generation;
      const stored = await updateStartView(db, owner, (gen) => {
        if (this.fenced || epoch !== this.viewEpoch || gen !== expected || (value && this.allowStartSave && !this.allowStartSave())) return undefined;
        return value && { ...value, ...stamp, v: 1, owner, gen, route: "ohbox", savedAt: now };
      });
      if (!stored || epoch !== this.viewEpoch) return false;
      this.lastWrite = value ? now : -Infinity;
      this.viewPresent = value !== null;
      this.lastView = content ?? "";
      return true;
    } catch {
      return false;
    }
  }

  residentBody(id: string): boolean {
    return this.resident.has(id) && this.records.get(BODY_PREFIX + id)?.entity === LOCAL_LOADING;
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
    this.resetView();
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
   * This database was DELETED under us — see the `onversionchange` handler. Once set, this
   * instance never opens again: reopening would recreate the mail a sign-out just removed.
   */
  private fenced = false;

  /**
   * The origin's wipe epoch as it stood when this instance was constructed. See
   * {@link WIPE_EPOCH}: a wipe that happened after this is a wipe this instance must honour,
   * even though it was never open to be told about it.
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
      // THE DEFAULT THAT WAS THE BUG. `dbName ?? "ohmail-mirror"` meant every account on a
      // browser opened the same database and inherited the previous one's cursor and
      // records — /sync is account-filtered but it only MERGES, so nothing ever removed
      // the other account's mail from the mirror and it rendered. There is no safe default
      // for "whose mail is this", so there is no default.
      throw new Error(
        "IndexedDbMirrorStore requires `owner` (a server-verified account id) — an unowned mirror is shared between accounts on the same browser",
      );
    }
    const factory = opts.factory ?? (typeof indexedDB !== "undefined" ? indexedDB : undefined);
    if (!factory) {
      throw new Error("IndexedDB is unavailable in this environment — use MemoryMirrorStore instead");
    }
    this.factory = factory;
    this.bus = new OutboxNoticeBus(outboxNoticeChannel(this.dbName), opts.notices);
  }

  private opening?: Promise<IDBDatabase>;
  private open(): Promise<IDBDatabase> {
    if (!this.viewArmed || this.db) return this.connect();
    return this.opening ??= this.connect().finally(()=>{this.opening=undefined;});
  }

  private async connect(): Promise<IDBDatabase> {
    // The origin-wide half of the fence, and the one that catches a FIRST open landing after a
    // wipe — see {@link WIPE_EPOCH}. Latched, so the answer cannot flicker back.
    if (readEpoch() !== this.bornEpoch) this.fenced = true;
    if (this.fenced) throw new Error(MIRROR_FENCED);
    if (this.db) return this.db;
    // WRITTEN DOWN BEFORE THE DATABASE EXISTS, not after. `open` with a version CREATES the
    // database, so a name recorded on success would be missing for exactly the failure that
    // leaves one behind — and the registry's whole job is to name mirrors a later sign-out
    // could otherwise not see (see `rememberMirror`). A name for a database that was never
    // created costs one delete of nothing.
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
    // BEFORE the handle is published, and therefore before `load()` can read a record out
    // of it. An ownership check that ran after hydration would be a check on data already
    // in memory and already renderable.
    await this.bindOwner(db);
    // AFTER `bindOwner`, because its foreign-stamp branch is itself a wipe and bumps the counter.
    // This is the baseline every write from this instance is fenced against until `load()` or a
    // `wipe()` moves it.
    this.generation = await this.readGeneration(db);
    /**
     * YIELD TO A DELETE. Measured, not theorised. `deleteDatabase` fires `versionchange` on every OPEN connection and
     * is BLOCKED until they all close. `deleteDatabase` here resolves on `onblocked` deliberately — hygiene must not
     * hang — so a connection that ignores `versionchange` turns "the local copy is wiped" into a silent no-op. And
     * the connection that blocks it is normally OUR OWN: the sign-out and account-erasure paths both run in the page
     * whose engine holds the mirror. Found by deleting a live account through the product's own screen and then
     * asking the browser what databases it still had: `ohmail-mirror:<account>` was still there, and a subsequent
     * `open()` hung behind the pending delete. Every existing test in `idb-owner.test.ts` called `close()` first, so
     * none of them could see it.
     */
    db.onversionchange = (ev) => {
      db.close();
      if (this.db === db) this.db = null;
      /**
       * AND A DELETE FENCES THIS STORE FOR GOOD: Yielding is only half of cooperating. `newVersion === null` means
       * the connection was closed for a DELETE, and every modern tab of this app runs this same handler — so the
       * usual two-tab sign-out does not even produce a `blocked`: both stores close, the delete succeeds, the verdict
       * is clean, and then the OTHER tab's next drain, flush or tap calls `open()`, recreates the database at
       * generation 0 and writes mail back into it. The person was told this browser holds nothing while a live tab
       * was re-filling it. So a delete is permanent for this instance. `open()` refuses afterwards; `load()` reads
       * that refusal as "empty", which is the truth and keeps a lingering page from throwing; every WRITE path lets
       * it through, because a write that silently vanished would be the same lie one layer down.
       */

      /**
       * The tab recovers by reloading, which is what a signed-out tab has to do anyway.
       */
      if ((ev as IDBVersionChangeEvent).newVersion === null) this.fenced = true;
    };
    this.db = db;
    return db;
  }

  /**
   * Claim this database for {@link owner}, or empty it first. Three cases, and the middle one is the whole point:
   * - **unstamped** — a database this build has never opened. Claim it. (A mirror written by a pre-repair build
   *   cannot appear here: that one is called {@link LEGACY_MIRROR_DB} and {@link purgeLegacyMirror} deletes it.)
   * - **stamped with somebody else** — should be unreachable, because the account is part of the name. Unreachable
   *   states are exactly the ones worth handling: WIPE, then claim. Refusing to open instead would leave a user
   *   staring at a broken client with no way out; wiping costs a re-bootstrap from `/sync` and is invisible.
   * - **stamped with us** — the ordinary path, one extra indexed read per session.
   */
  private async bindOwner(db: IDBDatabase): Promise<void> {
    if (this.owner === null) return;
    const read = db.transaction([META], "readonly");
    const stamped = await requestDone(read.objectStore(META).get(OWNER_KEY));
    await txDone(read);
    if (stamped === this.owner) return;

    const tx = db.transaction([ENTITIES, META], "readwrite");
    const meta = tx.objectStore(META);
    // Read the counter BEFORE the clear, in the same transaction: the clear takes it with
    // everything else, and a generation that reset to 0 on every foreign claim would let a stale
    // store's baseline match again by coincidence.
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
    // A FENCED STORE READS AS EMPTY, and does not throw. A page that lingers after a wipe (ours
    // shows a confirmation before navigating) must not die on an `InvalidStateError`, and the
    // honest answer to "what does this browser hold" is: nothing.
    if (this.fenced) {
      this.records.clear();
      this.meta.clear();
      this.highSeq = 0;
      this.ver++; // hydration is a change: any per-version cache over the records is stale
      return;
    }
    const db = await this.open();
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
      // Start the mirror read immediately. As on the ordinary path, collect
      // keys before asking for the large values. The small viewport read can
      // finish in the meantime. Both ranges and the cursor stay in this transaction.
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
    // The ownership stamp is this store's bookkeeping, not the application's meta — it
    // must not reach `getMeta` and from there a selector. The generation counter is the same
    // kind of thing, and `load()` is also where this instance's write baseline is re-read: a
    // hydration is by definition a fresh observation of the disk.
    this.meta.delete(OWNER_KEY);
    this.generation = generationOf(this.meta.get(GEN_KEY));
    this.meta.delete(GEN_KEY);
    this.viewPresent = this.meta.delete(START_VIEW);
    this.residentGeneration = this.generation;
    for (const key of bodies) {
      const id = String(key).slice(BODY_PREFIX.length);
      this.resident.add(id);
      this.records.set(String(key), {type: "message_body", id, seq: 0, entity: LOCAL_LOADING});
    }
    this.ver++;
  }

  sharedDiskName(): string {
    return this.dbName;
  }

  async readPersistedLocal<T>(type: string, id: string): Promise<T | undefined> {
    const db = await this.open();
    const tx = db.transaction([ENTITIES, META], "readonly");
    const meta = tx.objectStore(META);
    const [owner, record, gen] = await Promise.all([
      requestDone(meta.get(OWNER_KEY)),
      requestDone<MirrorRecord | undefined>(tx.objectStore(ENTITIES).get(`${type}:${id}`)),
      type === "message_body" && this.bodiesAfterList ? requestDone(meta.get(GEN_KEY)) : undefined,
    ]);
    await txDone(tx);
    if (type === "message_body" && this.bodiesAfterList) {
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
   * EVERY WRITE TRANSACTION THAT TOUCHED AN OUTBOX ROW SAYS SO once it has committed, so the other
   * windows re-read the outbox: a row on disk that a window's memory lacks is a send it cannot see.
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
   * THE COMPARE-AND-SET behind {@link BaseMirrorStore.adoptOrphanedOutbox}: the outbox's key range read and re-stamped
   * inside one write transaction under the generation fence, so two tabs adopting at once serialize here and the
   * second sees the first's stamp. A key range, never the whole store: a drive asks this, and a mailbox has 74k rows.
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
    if (dirty.length === 0 && cursor === null && metaEntries.length === 0) return;
    const db = await this.open();
    const tx = db.transaction([ENTITIES, META], "readwrite");
    const entities = tx.objectStore(ENTITIES);
    const meta = tx.objectStore(META);
    // ── THE FENCE. See {@link GEN_KEY} for why this read is HERE and not before the transaction.
    //
    // Awaiting a request inside an open IndexedDB transaction is sound and is what `load()`
    // already does: the transaction stays alive while a request is pending and commits only when
    // control returns to the event loop with none outstanding, so the puts below are still in
    // this transaction. `tx.abort()` on a mismatch is what makes the refusal atomic — nothing
    // this call was asked to write reaches disk, which is the same all-or-nothing shape the
    // persistence contract already assumes of a failure.
    const found = generationOf(await requestDone(meta.get(GEN_KEY)));
    if (found !== this.generation) {
      const expected = this.generation;
      // Adopt the new baseline BEFORE throwing: the recovery in `BaseMirrorStore` re-persists the
      // client-local records onto it immediately, and a store still holding the superseded number
      // would fence its own recovery for ever.
      this.generation = found;
      // Not awaited, deliberately. The abort's outcome is already decided and the only thing an
      // await could add is a hang if the event never arrives; IndexedDB serializes the next
      // transaction on these stores behind this one either way.
      try { tx.abort(); } catch { /* already settled */ }
      throw new MirrorGenerationChanged(expected, found);
    }
    if ((this.viewArmed || this.viewPresent) && dirty.some(invalidatesView)) this.invalidateView(meta);
    for (const rec of dirty) {
      entities.put(rec, `${rec.type}:${rec.id}`);
    }
    if (cursor !== null) meta.put(cursor, CURSOR_KEY);
    for (const [k, v] of metaEntries) meta.put(v, k);
    await commitWrite(tx);
    this.noticeOutbox(dirty.map((r) => `${r.type}:${r.id}`));
  }

  /**
   * The persisted half of {@link BaseMirrorStore.prune}: `delete`, not a tombstone `put`.
   *
   * ONE transaction over `entities` alone. It deliberately does not open `meta`: the cursor lives
   * there, and a prune that could not touch it even by mistake is a stronger statement than one
   * that merely does not. If this transaction aborts the rows come back on the next `load()`,
   * which is the harmless direction — the pass simply runs again after the next drain.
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
   * ONE TRANSACTION for the outbox's puts and deletes together — see `MirrorStore.commitLocal`. The generation fence
   * is read INSIDE the transaction for the same reason `persist` reads it there, and the same abort-on-mismatch makes
   * the refusal atomic: nothing this call was asked to write reaches disk. `META` is in the transaction only to read
   * that stamp and invalidate a saved viewport. It writes no cursor, so it cannot move the sync
   * cursor. "Died mid-transaction" and "aborted" are the same state to IndexedDB, which is exactly why this is the
   * seam the fault-injection tests use: a transaction that never completes is indistinguishable from a process that
   * stopped, and both leave disk untouched.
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
    /* A WITHDRAWN MARK, ITS DEBT AND THE WIRE FACT ARE NEVER WRITTEN OVER: another window's Cancel won
       its compare-and-set, and no later put of the row, the owning engine's included, takes them back
       (`carriedOutboxMarks`, the rule the paired page's store applies too). */
    for (const rec of puts) {
      const entity = rec.entity as Record<string, unknown> | null;
      if (rec.type !== OUTBOX_TYPE || entity === null || typeof entity !== "object") continue;
      const prior = await requestDone(entities.get(`${rec.type}:${rec.id}`)) as MirrorRecord | undefined;
      const carried = carriedOutboxMarks(entity, prior?.entity ?? null);
      if (carried !== null) rec.entity = carried;
    }
    if ((this.viewArmed || this.viewPresent) && (puts.some(invalidatesView) || deletes.some(key => key.startsWith("message:")))) {
      this.invalidateView(meta);
    }
    for (const rec of puts) entities.put(rec, `${rec.type}:${rec.id}`);
    for (const key of deletes) entities.delete(key);
    await commitWrite(tx);
    this.noticeOutbox([...puts.map((r) => `${r.type}:${r.id}`), ...deletes]);
  }

  /**
   * `keep` RIDES THROUGH THE CLEAR, inside this transaction.
   *
   * A 410 is a statement about the CURSOR, never about the user's intents, and the seq-0 rows —
   * the durable outbox above all — derive from nothing a re-bootstrap can bring back. The engine
   * used to snapshot them, call this, and write them back one at a time; a kill between the clear
   * and the write-back, or a single refused re-put, lost them. Here there is no window: the clear
   * and the re-put are the same transaction, so either the wipe happened with the rows intact or
   * it did not happen at all.
   */

  /**
   * WHAT rides is read HERE, not remembered by a caller. This database is the account's, shared
   * with every other tab, so the carried rows on it are read inside this same transaction and
   * unioned with what the caller holds ({@link wipeKeepUnion}) — the transaction that empties the
   * store is the only place the tabs are serialized, and therefore the only honest reader.
   */
  protected async wipe(keep: MirrorRecord[] = []): Promise<void> {
    this.resident.clear();
    this.resetView();
    const db = await this.open();
    const tx = db.transaction([ENTITIES, META], "readwrite");
    const meta = tx.objectStore(META);
    // Read before the clear takes it — see `bindOwner` for why the counter must not reset.
    const gen = generationOf(await requestDone(meta.get(GEN_KEY)));
    const entities = tx.objectStore(ENTITIES);
    const onDisk = await carriedOnDisk(entities);
    entities.clear();
    // Straight back in, before this transaction commits.
    for (const rec of wipeKeepUnion(onDisk, keep.filter((rec) => !isCalendarQueueType(rec.type)))) entities.put(rec, `${rec.type}:${rec.id}`);
    meta.clear();
    // Clearing META drops the stamp too. Re-write it in the SAME transaction: a database
    // that is empty and unowned would be silently claimable by the next account to open
    // it, which is the state this whole mechanism exists to make impossible.
    if (this.owner !== null) meta.put(this.owner, OWNER_KEY);
    if (this.calendarOnly) {
      meta.put(true, CALENDAR_ONLY_KEY);
      meta.put(true, CALENDAR_KEEPER_READY);
    }
    // THE BUMP, in the transaction that does the emptying. Every OTHER connection open on this
    // database is now writing against a baseline that no longer exists and will be refused by
    // the fence in `persist`; this instance moves its own baseline forward so its own next write
    // is not refused for the wipe it just performed.
    const next = gen + 1;
    meta.put(next, GEN_KEY);
    await commitWrite(tx);
    this.generation = next;
    this.noticeOutbox([...onDisk, ...keep].map((r) => `${r.type}:${r.id}`));
  }

  close(): void {
    this.resetView();
    this.db?.close();
    this.db = null;
    this.bus.close();
  }
}

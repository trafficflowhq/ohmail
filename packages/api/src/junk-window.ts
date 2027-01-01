import { signalMailWorker } from "@trafficflow/db";
import { createHash, randomUUID } from "node:crypto";
import { and, desc, eq, gt, inArray, isNotNull, isNull, lte, ne, or, sql, type SQL } from "drizzle-orm";
import { dialect } from "@trafficflow/db/dialect";
import {
  assertOrganizerRole, clearLegacyJunkSweepNotice, fenceErased, retireLegacyJunkSweep,
  contacts, folderState, junkRescues, junkSweepCandidateWhere, mailboxes, messages, passMark, queueJunkSweep,
  lockAccountRuleKeys, recordRuleDelta, ruleMatchKeySql, rules as rulesTbl,
  writeRuleUnderKey, type LedgerTx, type RuleRowWrite, type Tx, upgradeContactsToPerson,
} from "@trafficflow/db";
import {
  FOLDER_PAGE_MAX, epochOf, sameEpoch,
  type FolderPage, type FolderPageItem, type FolderSearchPage,
} from "@trafficflow/core/adapters/imap";
import { makeDrizzleRepo } from "@trafficflow/core/adapters/drizzle-repo";
/* `core/mail`, never the default barrel: the barrel re-exports `ai/workflows/*`, whose workflow runner
 * imports the db cloud barrel — so one barrel import here pulls the hosted schema (billing,
 * credits, staff grants) into the LOCAL ENGINE bundle this module is part of. The mail subpath
 * is the same surface minus `ai/*`; every name below lives outside it. */
import { CONSENTING_DESTINATIONS, createLogger, normalizeMime } from "@trafficflow/core/mail";
import {
  ServiceError, requireImapUint32, runAgain, withAccountTx, type ServiceContext,
} from "@trafficflow/services/mail";
import {
  WINDOW_CURSOR_MAX_CHARS, mergeWindowLanes, midKey, mintWindowCursor, parseWindowCursor,
  requireRealEpoch, requireWindowFolders, windowMailboxesOf, type CursorEntry,
} from "./folder-window.js";
import { IMAP_DOOR_DEADLINE_MS, isImapDoorTimeout, withinDoorBudget } from "./imap-door.js";
import type { ApiDeps } from "./deps.js";
import { raced } from "./imap-budget.js";

/**
 * The Junk window — a live, un-mirrored view of the provider's own \Junk (FOLDERS-SPEC.md §16.2).
 * Junk never enters `messages` or any client mirror. LIST and BODY are the two READS that dial:
 * they open a short-lived connection through `withinDoorBudget`, serve only `connected` mailboxes,
 * store no bytes, and answer 410 on an epoch mismatch. NOTHING HERE APPLIES ORGANIZATION. The
 * rescue and the sweep are COMMANDS — a `junk_rescues` row and a pass request — recorded with the
 * doorbell and executed by the organizer under its lease, which is what this server promises of
 * every move it makes. The second verb's allow rides the rescue's own transaction.
 */

/** The junk body read's transfer ceiling — a bounded window never pulls a 90 MB spam payload. */
export const JUNK_BODY_MAX_BYTES = 2_000_000;

/** The normal IMAP door deadline for a body read or a continuation interrupted on an earlier page. */
export const JUNK_READ_TIMEOUT_MS = IMAP_DOOR_DEADLINE_MS;

const rescueLog = createLogger({ service: "screener" });
const JUNK_PAGE_DIALS = 4;
const JUNK_PAGE_BUDGET_MS = 3_000;
const junkReads = new Set<Promise<void>>();

/** One row of the merged window list, origin attributed. */
export interface JunkItem extends Omit<FolderPageItem, "seq"> {
  mailboxId: string;
  uidValidity: string;
  /**
   * WHO FILED IT (§16.2's origin marker): `"verdict"` — the message-id matches a mirror row our
   * spam verdict (or the one-time sweep) parked at this mailbox's junk path
   * (`messages.native_locator`, written by the worker's filing completion); `"provider"` —
   * everything else, i.e. the mail server's own filter.
   */
  origin: "verdict" | "provider";
  /**
   * A STANDING "not junk" command on this row (`junk_rescues`): `"queued"` — recorded, waiting for
   * the organizer's next cycle; `"refused"` — the mail server would not take the move after the
   * backoff ladder ran out, and a fresh press tries once more. ABSENT means no command, never
   * `null`: the row leaves the window when the move lands, so "no command" and "moved" are the
   * same fact from here and the client needs one shape for it.
   */
  rescue?: "queued" | "refused";
  /**
   * Where "Not junk" brings this letter by the person's own rule for its sender. ABSENT means the inbox:
   * no such rule, one that keeps the mail back, or a letter ohmail does not hold.
   */
  place?: string;
  /** The standing command's id, beside `rescue` — what `DELETE /screener/junk/rescue/:id` names. */
  rescueId?: string;
}

export interface JunkMailboxState {
  id: string;
  address: string;
  /**
   * The per-mailbox degrade, stated instead of thrown: `"ok"` — the folder was read;
   * `"no_junk_folder"` — the mailbox has no native \Junk (the §16.2 degrade: the segment says
   * so); `"unreachable"` — the dial or the read failed just now (the honest failed state — an
   * empty list is never substituted for it); `"pending"` — the page budget elapsed before admission.
   */
  window: "ok" | "no_junk_folder" | "unreachable" | "pending";
  /**
   * THIS mailbox's pagination cursor was DISCARDED — its UIDVALIDITY changed (the folder was
   * purged/recreated), so the rows in this answer are its new TOP page, not a continuation.
   * The client restarts its window on seeing one (an epoch change with an EMPTY new folder has
   * no row to detect it by, which is why this is stated rather than inferred).
   */
  reset?: boolean;
}

export interface JunkPage {
  mailboxes: JunkMailboxState[];
  items: JunkItem[];
  /** Opaque older-page cursor (per-mailbox epoch + seq watermarks); null when drained. */
  nextCursor: string | null;
}

/**
 * How large a junk-window cursor may be on the wire — {@link WINDOW_CURSOR_MAX_CHARS}' argument,
 * kept under this name because the route and its tests know the ceiling by it.
 */
export const JUNK_CURSOR_MAX_CHARS = WINDOW_CURSOR_MAX_CHARS;

/** The opaque cursor carries each mailbox's watermark and any deferred read. Malformed input is a 400. */
const parseCursor = (raw: string | undefined): Record<string, CursorEntry> =>
  parseWindowCursor(raw, "junk-window", JUNK_CURSOR_MAX_CHARS, true);

/** The foundation gate every junk route shares: the window exists only behind "Use folders". */
const requireFolders = (deps: ApiDeps, accountId: string): Promise<void> =>
  requireWindowFolders(deps, accountId, "the Junk window");

/** The account's mailboxes with their resolved junk paths — {@link windowMailboxesOf}'s rule. */
async function junkMailboxesOf(
  deps: ApiDeps, accountId: string, mailboxId?: string,
): Promise<Array<{ id: string; address: string; junkFolder: string | null }>> {
  const rows = await windowMailboxesOf(deps, accountId, mailboxes.junkFolder, mailboxId);
  return rows.map((r) => ({ id: r.id, address: r.address, junkFolder: r.folder }));
}

type JunkBox = Awaited<ReturnType<typeof junkMailboxesOf>>[number];
type JunkAdapter = Parameters<Parameters<typeof withinDoorBudget>[2]>[0];

/** Both window reads share the process's dial slots and spend only one page deadline. */
async function readJunkPage(
  deps: ApiDeps,
  boxes: JunkBox[],
  before: Record<string, CursorEntry>,
  read: (adapter: JunkAdapter, folder: string, held: CursorEntry | undefined) => Promise<FolderPage | null>,
  event: string,
) {
  const states = new Map<string, JunkMailboxState>(boxes.map(({ id, address, junkFolder }) => [id, {
    id, address, window: junkFolder === null ? "no_junk_folder" : "pending",
  }]));
  const ordered = new Map(boxes.filter((box) => box.junkFolder !== null).map((box) => [box.id, box]));
  // Positions are minted in oldest-waiting order. Give deferred mailboxes first use of the page.
  const pendingFirst = Object.keys(before).flatMap((id) => before[id]?.pending && ordered.has(id)
    ? [ordered.get(id)!] : []);
  for (const box of pendingFirst) ordered.delete(box.id);

  // First paint spends the short budget. A continuation for an interrupted read gives the
  // provider the normal door budget, including after a continuation hits a different server.
  const retrying = pendingFirst.some(({ id }) => before[id]?.timedOut === true);
  const pageBudget = retrying ? JUNK_READ_TIMEOUT_MS : Math.min(JUNK_READ_TIMEOUT_MS, JUNK_PAGE_BUDGET_MS);
  const deadline = Date.now() + pageBudget;
  const active = new Set<Promise<void>>();
  const pages: Array<{ boxId: string; page: FolderPage }> = [];
  const started = new Set<string>();
  const remaining = () => deadline - Date.now();

  for (const box of [...pendingFirst, ...ordered.values()]) {
    while (junkReads.size >= JUNK_PAGE_DIALS && remaining() > 0) {
      await raced(Promise.race(junkReads), remaining()).catch(() => undefined);
    }
    if (remaining() <= 0) break;
    const state = states.get(box.id)!;
    const held = before[box.id];
    const budgetMs = Math.max(1, remaining());
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), budgetMs);
    let task: Promise<void>;
    task = withinDoorBudget(deps, box.id, (adapter) => read(adapter, box.junkFolder!, held?.s ? held : undefined), {
      budgetMs, open: { signal: controller.signal },
    }).then((page) => {
      if (remaining() <= 0) return;
      if (page === null) {
        state.window = "no_junk_folder";
        return;
      }
      state.window = "ok";
      if (held?.s && !sameEpoch(epochOf(held.v), epochOf(page.uidValidity))) state.reset = true;
      pages.push({ boxId: box.id, page });
    }, (err: unknown) => {
      if (isImapDoorTimeout(err)) controller.abort();
      deps.logger?.warn?.(event, { mailboxId: box.id, err });
      if (remaining() <= 0 || controller.signal.aborted) return;
      state.window = "unreachable";
    }).finally(() => {
      clearTimeout(timer);
      active.delete(task);
      junkReads.delete(task);
    });
    active.add(task);
    junkReads.add(task);
    started.add(box.id);
  }

  if (active.size > 0) await raced(Promise.all(active), Math.max(1, remaining())).catch(() => undefined);
  // The merge takes the first input on equal dates; without this the server's answer order decides.
  pages.sort((x, y) => (x.boxId === y.boxId ? 0 : x.boxId < y.boxId ? -1 : 1));
  // Keep the positions of successful, drained mailboxes while another mailbox still owes a read.
  const deferred = [...states.values()].filter((state) =>
    state.window === "pending" || state.window === "unreachable");
  const { taken, nextBefore } = mergeWindowLanes(pages, before, deferred.length > 0);
  const next: Record<string, CursorEntry> = {};
  const waiting = (id: string): CursorEntry => ({ ...(before[id] ?? { v: "1", s: 0 }), pending: true });
  for (const state of deferred) {
    if (!started.has(state.id)) next[state.id] = waiting(state.id);
  }
  for (const state of deferred) {
    if (started.has(state.id)) {
      const interrupted = state.window === "pending";
      state.window = "unreachable";
      next[state.id] = { ...waiting(state.id), ...(interrupted ? { timedOut: true } : {}) };
    }
  }
  for (const [id, position] of Object.entries(nextBefore)) {
    next[id] = { v: position.v, s: position.s };
  }
  return {
    taken,
    states: [...states.values()],
    nextCursor: mintWindowCursor(next),
    cut: pages.some(({ page }) => page.nextBeforeSeq !== null)
      || pages.reduce((count, { page }) => count + page.items.length, 0) > taken.length,
  };
}

/** Merge bounded reads of the provider folders in per-mailbox sequence order. */
export async function listJunk(
  deps: ApiDeps, accountId: string, opts: { cursor?: string } = {},
): Promise<JunkPage> {
  await requireFolders(deps, accountId);
  const before = parseCursor(opts.cursor);
  const boxes = await junkMailboxesOf(deps, accountId);
  const { taken, states, nextCursor } = await readJunkPage(deps, boxes, before, (adapter, folder, held) =>
    adapter.listFolderPage(folder, {
      limit: FOLDER_PAGE_MAX,
      ...(held === undefined ? {} : { beforeSeq: held.s, expectUidValidity: held.v }),
    }), "junk_window_read_failed");

  const items: JunkItem[] = taken.map(({ boxId, uidValidity, row }) => {
    const { seq: _seq, ...header } = row;
    return { ...header, mailboxId: boxId, uidValidity, origin: "provider" as const };
  });

  // ── Origin attribution: the verdict's husk keeps the message-id, and the filing completion
  // parks `native_locator` at the junk path — so a live junk row whose mid matches such a row
  // was filed by US on the user's order. Bounded: at most one IN() over this page's mids.
  await attributeOrigin(deps, accountId, items, boxes);
  // …and whether a "not junk" press is already standing on any of them, so a row the person
  // pressed says so instead of offering the press again (§16.2's queued command).
  await attributeRescues(deps, accountId, items);

  return { mailboxes: states, items, nextCursor };
}

/** Longest search term the window accepts — a bound on what is handed to the provider's SEARCH. */
export const JUNK_SEARCH_MAX_CHARS = 120;

export interface JunkSearchPage {
  mailboxes: JunkMailboxState[];
  items: JunkItem[];
  /** Some mailbox matched more than its page carried — the rows are the newest hits only. */
  truncated: boolean;
  nextCursor: string | null;
}

/**
 * Origin attribution shared by the list and the search: a live junk row whose message-id matches
 * a mirror row parked at this mailbox's junk path was filed by US on the user's order, unless that
 * row was read there first: then the mail server filed it. Bounded: at most one IN() over the rows' mids. Mutates `origin` in place, and takes out a row whose own
 * letter is filed elsewhere and waits only for its move: every list shows it at its new place.
 */
async function attributeOrigin(
  deps: ApiDeps, accountId: string, items: JunkItem[],
  boxes: Array<{ id: string; junkFolder: string | null }>,
): Promise<void> {
  const keys = [...new Set(items.map((i) => i.messageIdHeader).filter((m): m is string => m !== null).map(midKey))];
  if (keys.length === 0) return;
  const junkPathOf = new Map(boxes.map((b) => [b.id, b.junkFolder]));
  // Both spellings are asked for, so a mirror row stored either way is found; the comparison
  // below is on the normalised key regardless.
  const wanted = [...new Set(keys.flatMap((k) => [k, `<${k}>`]))];
  const rows = await deps.db
    .select({
      id: messages.id, messageIdHeader: messages.messageIdHeader, mailboxId: messages.mailboxId, nativeLocator: messages.nativeLocator,
      desired: folderState.desiredFolder, observed: folderState.observedFolder, setBy: folderState.lastSetBy,
    })
    .from(messages)
    .leftJoin(folderState, eq(folderState.messageId, messages.id))
    .where(and(eq(messages.accountId, accountId), inArray(messages.messageIdHeader, wanted)));
  const filedByUs = new Set(
    rows
      .filter((r) => {
        const loc = r.nativeLocator as { folder?: string } | null;
        return r.messageIdHeader !== null && r.setBy !== "external"
          && loc?.folder !== undefined && loc.folder === junkPathOf.get(r.mailboxId);
      })
      .map((r) => `${r.mailboxId} ${midKey(r.messageIdHeader!)}`),
  );
  /** The row's own letter, by where it lies: its Message-ID alone names every copy of it. */
  const letterAt = new Map(rows.filter((r) => {
    const loc = r.nativeLocator as { folder?: string } | null;
    return loc?.folder !== undefined && loc.folder === junkPathOf.get(r.mailboxId);
  }).map((r) => [`${r.mailboxId} ${(r.nativeLocator as { ref?: string }).ref ?? ""}`, r]));
  const letterOf = (it: JunkItem) => letterAt.get(`${it.mailboxId} ${it.uidValidity}:${it.uid}`);
  const staying = items.filter((it) => {
    const r = letterOf(it);
    return r === undefined || r.setBy !== "us" || r.desired === SPAM_RULE_DESTINATION || r.desired === r.observed
      || r.observed !== junkPathOf.get(r.mailboxId);
  });
  if (staying.length < items.length) items.splice(0, items.length, ...staying);
  const places = await makeDrizzleRepo(deps.db as unknown as Parameters<typeof makeDrizzleRepo>[0])
    .notJunkPlaces(accountId, items.flatMap((it) => letterOf(it)?.id ?? []));
  for (const it of items) {
    // A copy the mail server put here itself stays the server's, whatever was decided about another copy.
    if (it.messageIdHeader !== null && letterOf(it)?.setBy !== "external"
        && filedByUs.has(`${it.mailboxId} ${midKey(it.messageIdHeader)}`)) {
      it.origin = "verdict";
    }
    const place = places.get(letterOf(it)?.id ?? "");
    if (place !== undefined) it.place = place;
  }
}

/**
 * A standing rescue command per row, for the list and the search alike. ONE indexed read over the
 * page's own keys — never a scan of the mailbox's whole queue, which a refused row can sit in
 * indefinitely: the predicate names the mailboxes, the epochs and the UIDs the page carries, and
 * the triple is matched exactly in memory afterwards (the three `IN`s together admit a cross
 * product the join must not). Mutates `rescue` in place, leaving it ABSENT where nothing stands.
 */
async function attributeRescues(deps: ApiDeps, accountId: string, items: JunkItem[]): Promise<void> {
  if (items.length === 0) return;
  const boxIds = [...new Set(items.map((i) => i.mailboxId))];
  const epochs = [...new Set(items.map((i) => i.uidValidity))].map((v) => BigInt(v));
  const uids = [...new Set(items.map((i) => i.uid))];
  const rows = await deps.db
    .select({
      id: junkRescues.id, mailboxId: junkRescues.mailboxId, uidvalidity: junkRescues.uidvalidity,
      uid: junkRescues.uid, status: junkRescues.status,
    })
    .from(junkRescues)
    .where(and(
      eq(junkRescues.accountId, accountId),
      inArray(junkRescues.mailboxId, boxIds),
      inArray(junkRescues.uidvalidity, epochs),
      inArray(junkRescues.uid, uids),
    ));
  const standing = new Map(
    rows.map((r) => [`${r.mailboxId} ${String(r.uidvalidity)} ${r.uid}`, r]),
  );
  // The column's word is `pending`; the wire's is `queued`. Two vocabularies deliberately: the
  // row is pending against a QUEUE, and what a person is told is that their press is queued.
  for (const it of items) {
    const row = standing.get(`${it.mailboxId} ${it.uidValidity} ${it.uid}`);
    if (row?.status === "pending") it.rescue = "queued";
    else if (row?.status === "refused") it.rescue = "refused";
    if (it.rescue !== undefined) it.rescueId = row!.id;
  }
}

/** Search and list use the same page scheduler. Search watermarks count UIDs. */
export async function searchJunk(
  deps: ApiDeps, accountId: string, query: string, opts: { cursor?: string } = {},
): Promise<JunkSearchPage> {
  await requireFolders(deps, accountId);
  const term = query.trim();
  if (term.length === 0 || term.length > JUNK_SEARCH_MAX_CHARS) {
    throw new ServiceError("validation_failed", 400, `q must be 1–${JUNK_SEARCH_MAX_CHARS} characters`);
  }
  const before = parseCursor(opts.cursor);
  const boxes = await junkMailboxesOf(deps, accountId);
  const { taken, states, nextCursor, cut } = await readJunkPage(deps, boxes, before, async (adapter, folder, held) => {
    const page: FolderSearchPage | null = await adapter.searchFolderPage(folder, term, {
      limit: FOLDER_PAGE_MAX,
      ...(held === undefined ? {} : { before: { uid: held.s, epoch: epochOf(held.v) } }),
    });
    if (page === null) return null;
    return {
      uidValidity: page.uidValidity,
      total: page.items.length,
      items: page.items.map((row) => ({ ...row, seq: row.uid })),
      nextBeforeSeq: page.next?.uid ?? (page.truncated ? page.items.at(-1)?.uid ?? null : null),
    };
  }, "junk_window_search_failed");
  const items: JunkItem[] = taken.map(({ boxId, uidValidity, row }) => {
    const { seq: _seq, ...header } = row;
    return { ...header, mailboxId: boxId, uidValidity, origin: "provider" as const };
  });
  await attributeOrigin(deps, accountId, items, boxes);
  await attributeRescues(deps, accountId, items);
  return { mailboxes: states, items, truncated: cut, nextCursor };
}

/**
 * The BODY on open — fetched live, parsed, returned as TEXT, never persisted and never HTML:
 * junk is the one pile whose bodies are hostile by definition, and a plain-text rendering loads
 * no remote content, runs no markup, and fires no tracker. The session cache is the client's.
 * EPOCH-BOUND: the caller names the UIDVALIDITY its row came from, and a folder renumbered
 * since answers 410 — never the body of whatever message now wears the UID.
 */
/**
 * A UIDVALIDITY that arrived over the wire is only usable if it is a real epoch — a positive
 * integer, no leading zero, no sign, no exponent, no whitespace. The verbs below build
 * `${uidValidity}:${uid}` from it, and the adapter's epoch guard treats `"0"` as "never claimed
 * an epoch" — correct for the worker's internally minted sentinels, wrong for a number a request
 * chose: `uidValidity=0` would switch the guard off for the caller's own rescue. The boundary
 * that accepts the value refuses it, here rather than per route, so every caller gets one rule.
 * Not `Number(v) > 0`: that accepts `"1e9"`, `" 7 "`, `"0x7"` and `"Infinity"`, and the
 * downstream comparison is a string one.
 */
export async function junkBody(
  deps: ApiDeps, accountId: string,
  args: { mailboxId: string; uid: number; uidValidity: string },
): Promise<{ subject: string; text: string }> {
  requireRealEpoch(args.uidValidity);
  // The UID has the same protocol ceiling as its epoch and had none: `?uid=1e100` is an integer
  // to JavaScript, survived the route's own check, and was written into a FETCH command. See
  // `requireImapUint32`.
  requireImapUint32(args.uid, "uid");
  await requireFolders(deps, accountId);
  const [box] = await junkMailboxesOf(deps, accountId, args.mailboxId);
  if (!box || box.junkFolder === null) {
    throw new ServiceError("no_junk_folder", 404, "this mailbox has no Junk folder");
  }
  // Under the door budget, like every other dial here: a body read has no ceiling of its own on
  // how long the server may take, and a `finally { close() }` queues its LOGOUT behind the hang.
  const fetched = await withinDoorBudget(
    deps, args.mailboxId,
    (adapter) => adapter.fetchByUid(box.junkFolder!, [args.uid], { maxBytes: JUNK_BODY_MAX_BYTES }),
    { budgetMs: JUNK_READ_TIMEOUT_MS },
  );
  if (!sameEpoch(epochOf(fetched.uidValidity), epochOf(args.uidValidity))) {
    throw new ServiceError("junk_message_gone", 410, "the Junk folder changed under this row — reload the list");
  }
  if (fetched.oversize.includes(args.uid)) {
    throw new ServiceError("junk_body_too_large", 413, "this message is too large to preview here — read it in your own mail client");
  }
  const create = fetched.creates.find((c) => c.raw !== undefined);
  if (!create || !create.raw) {
    throw new ServiceError("junk_message_gone", 410, "this message is no longer in the Junk folder");
  }
  const parsed = await normalizeMime(create.raw);
  return { subject: parsed.subject, text: parsed.textBody };
}

/** The spam-promoting destination a verdict's rule carries — the one the second verb disables. */
const SPAM_RULE_DESTINATION = "ohmail/Quarantine";
/** Where a minted allow files — the Screener yes-decision's default (`YES_FOLDER`). */
const ALLOW_RULE_DESTINATION = "INBOX";
/** Every allow-side destination — core's one list, both News spellings for rules stored before 0.22. */
const ALLOW_SIDE = CONSENTING_DESTINATIONS;

export interface AllowSenderOutcome {
  /** Rule ids this press DISABLED — the sender's own spam-promoting rules. */
  disabledRuleIds: string[];
  /** The one rule under the sender's key the press wrote (minted, or converged onto); null when it already allowed them. */
  createdRuleId: string | null;
}

/**
 * The address half of the second verb, checked WHERE EVERY REFUSAL BELONGS — above the first
 * write. `allowSender` normalises again rather than trusting the caller to have called this: one
 * of the two is the door and the other is the guard, and a guard that can be skipped is not one.
 */
function normalizeAllowAddress(address: string): string {
  const addr = address.trim().toLowerCase();
  if (addr.length === 0 || !addr.includes("@")) {
    throw new ServiceError("unprocessable", 422, "this message has no sender address to allow");
  }
  return addr;
}

/**
 * "ALWAYS ALLOW THIS SENDER" — the rule half of the second verb: the sender's one allow rule, the
 * `contacts` row, the change rows, and the one thing it cannot assume — that the sender's spam
 * rule is switched off first, since deny outranks allow at equal priority and specificity.
 *
 * IT TAKES THE CALLER'S TRANSACTION: two sequenced ones left a rule standing with no move behind
 * it. It fences at the top anyway (`contacts` and `rules` hang off the account alone and
 * `accounts` survives erasure), then takes the account's rule-key lock before its first `rules`
 * statement.
 */
async function allowSender(
  tx: LedgerTx, accountId: string, address: string, nowAt: Date, pressedAt?: Date,
): Promise<AllowSenderOutcome> {
  // `dialect(tx)` and not the caller's handle: the brand travels to a transaction object, and
  // reading it from the tx is what keeps this true on a device store as well as a server.
  await fenceErased(tx as unknown as Tx, dialect(tx as unknown as Parameters<typeof dialect>[0]), { accountId });
  const addr = normalizeAllowAddress(address);
  // The rule-key lock before the first `rules` statement, every rules writer's order.
  await lockAccountRuleKeys(tx as unknown as Tx, accountId);
  /* A PRESS THAT WAITED (its page ended under the Undo, and a later one carried it here) is older than it looks: what the
     person decided since about all of this sender's mail stands, switching their rule off too, and the letter alone
     moves. A machine's filing since does not: pressed first, the allow would have kept it out. */
  if (pressedAt !== undefined) {
    const [later] = await tx.select({ id: rulesTbl.id }).from(rulesTbl).where(and(
      eq(rulesTbl.accountId, accountId),
      eq(rulesTbl.kind, "sender"),
      sql`${ruleMatchKeySql(rulesTbl.match)} = ${addr}`,
      isNull(rulesTbl.subjectContains),
      isNull(rulesTbl.bodyContains),
      or(isNotNull(rulesTbl.personDecidedAt), eq(rulesTbl.provenance, "manual")),
      or(
        gt(rulesTbl.routeUpdatedAt, pressedAt),
        and(or(isNull(rulesTbl.routeUpdatedAt), eq(rulesTbl.enabled, false)), gt(rulesTbl.updatedAt, pressedAt)),
      ),
    )).limit(1);
    if (later) return { disabledRuleIds: [], createdRuleId: null };
  }
  // 1. The spam-promoting rules for THIS address, switched off. `.returning()` so the change
  //    rows describe exactly the rows that flipped — an already-disabled rule is not re-announced.
  //    One for a subject or for words in the body that was made after a press that waited stays on.
  const disabled = await tx.update(rulesTbl)
    .set({ enabled: false, updatedAt: nowAt })
    .where(and(
      eq(rulesTbl.accountId, accountId),
      eq(rulesTbl.kind, "sender"),
      sql`${ruleMatchKeySql(rulesTbl.match)} = ${addr}`,
      eq(rulesTbl.destination, SPAM_RULE_DESTINATION),
      eq(rulesTbl.enabled, true),
      pressedAt === undefined ? undefined : or(
        and(isNull(rulesTbl.subjectContains), isNull(rulesTbl.bodyContains)),
        isNull(rulesTbl.routeUpdatedAt), lte(rulesTbl.routeUpdatedAt, pressedAt),
      ),
    ))
    .returning({ id: rulesTbl.id });
  await recordRuleDelta(tx, accountId, disabled.map((r) => r.id), "update");

  // 2. The admission — the yes-decision's `contacts` row, idempotent.
  await tx.insert(contacts).values({ accountId, address: addr, source: "person" })
    .onConflictDoNothing({ target: [contacts.accountId, contacts.address] });
  await upgradeContactsToPerson(tx, accountId, [addr]);

  /* 3. ONE RULE PER KEY: the sender's bare key converges onto its ACTING row. An enabled row on
     the allow side already admits them and keeps its place (both News spellings count); anything
     else — a screen-out, the spam rule just switched off — becomes the allow into the Ohbox. It is
     THE PERSON'S OWN RULE: every press stamps the row, one that already admits included (so the HEY
     import no longer owns it), and unless it is already theirs (manual or migrated) it becomes
     `manual`, so a graduation never retargets it. The backlog is asked for when the routing moved. */
  const retro: RuleRowWrite = { retroRequestedAt: nowAt, retroDoneAt: null, retroCursor: null, retroMoved: 0 };
  // Whether the press moved anything the Rules page shows (the stamp alone is not on it).
  let shown = false;
  const wrote = await writeRuleUnderKey(tx as unknown as Tx, {
    accountId, now: nowAt, overExisting: "converge",
    key: { kind: "sender", match: addr, subjectContains: null, bodyContains: null },
    diff: (row) => {
      const admits = row.enabled && ALLOW_SIDE.includes(row.destination);
      const d: RuleRowWrite = {};
      if (!admits && row.destination !== ALLOW_RULE_DESTINATION) d.destination = ALLOW_RULE_DESTINATION;
      if (!row.enabled) d.enabled = true;
      // Manual and migrated rows are already the person's; a learned or seeded one becomes theirs.
      if (row.provenance !== "manual" && row.provenance !== "migrated") d.provenance = "manual";
      if (row.personDecidedAt === null) d.personDecidedAt = nowAt;
      shown = d.destination !== undefined || d.enabled === true || d.provenance !== undefined;
      return d.destination !== undefined || d.enabled === true ? { ...d, ...retro } : d;
    },
    /* The backlog comes with the rescue. "Not junk" says this sender's mail belongs in the Ohbox,
       and the message being rescued is rarely their only one — without the stamp the rest stays
       wherever the spam verdict put it, because NULL is read everywhere as "nobody asked". */
    insert: { destination: ALLOW_RULE_DESTINATION, provenance: "manual", enabled: true, retroRequestedAt: nowAt, personDecidedAt: nowAt },
  });
  const created = wrote.op === "create" || (wrote.op === "update" && shown);
  return { disabledRuleIds: disabled.map((r) => r.id), createdRuleId: created ? wrote.ruleId : null };
}

/** What a press leaves behind: the command's id, and the allow half when the second verb ran. */
export interface JunkRescueQueued {
  status: "queued";
  rescueId: string;
  /** Present only for the second verb: what the allow half did, in the same transaction. */
  allowed?: AllowSenderOutcome;
}

/**
 * "NOT JUNK" — the rescue (§16.2/G3): the user's command to move ONE message out of Junk to the place
 * of their own rule for its sender, else to INBOX, RECORDED and handed to the organizer. The API never opens IMAP to APPLY organization, so
 * this writes a `junk_rescues` row and rings the doorbell; `junkRescuePass` makes the move under
 * the epoch guard and the lease, and deletes the row. Answered 202: nothing has moved yet.
 *
 * With `allow`, {@link allowSender} runs in THE SAME TRANSACTION, so an interruption leaves
 * NEITHER half. A RE-PRESS resets the ONE command rather than queueing a second move — the UNIQUE
 * is the locator — and `attempts` is left: a second press buys the next rung, not a fresh ladder.
 */
export async function rescueJunk(
  deps: ApiDeps, ctx: ServiceContext,
  args: { mailboxId: string; uid: number; uidValidity: string; allow?: { sender: string; pressedAt?: Date } },
): Promise<JunkRescueQueued> {
  const accountId = ctx.accountId;
  // BOTH protocol values, and BEFORE any write. `junkBody` got this guard and this seam did not —
  // the second door onto the same coordinate, which is the shape a per-route check produces.
  requireImapUint32(args.uid, "uid");
  requireRealEpoch(args.uidValidity);
  /* RUN AGAIN when Postgres kills it: the sender's spam rule goes off before the contact is written, and a send
     that is done writes the same contact first. The whole press: a mailbox can have found another organizer
     since. The worker is asked inside the transaction, so once. */
  return runAgain(rescueLog, "junk_rescue_retried", { accountId }, () => rescueOnce(deps, ctx, args));
}

/** {@link rescueJunk}, one try. */
async function rescueOnce(
  deps: ApiDeps, ctx: ServiceContext,
  args: { mailboxId: string; uid: number; uidValidity: string; allow?: { sender: string; pressedAt?: Date } },
): Promise<JunkRescueQueued> {
  const accountId = ctx.accountId;
  /* -- A READER RESCUES NOTHING FROM JUNK (mail 0083) --------------------------------------
   *
   * "Not junk" is an organizing act against a mailbox this install may not be arranging — the
   * move itself now, and on the second verb a rule change. It sits with the other refusals ABOVE
   * THE FIRST WRITE, which is this function's own stated discipline.
   */
  await assertOrganizerRole(deps.db as unknown as Tx, dialect(deps.db), accountId, args.mailboxId);
  await requireFolders(deps, accountId);
  const [box] = await junkMailboxesOf(deps, accountId, args.mailboxId);
  if (!box || box.junkFolder === null) {
    throw new ServiceError("no_junk_folder", 404, "this mailbox has no Junk folder");
  }
  // The sender's own shape, above the write like every other refusal here.
  const sender = args.allow !== undefined ? normalizeAllowAddress(args.allow.sender) : null;
  const nowAt = deps.now?.() ?? ctx.now();

  /* THE MAILBOX ARM TOO, not the account alone: `junk_rescues` is keyed by mailbox and a mailbox
     erasure leaves the account standing. The account is fenced as the transaction opens; the
     second verb then takes the rule-key lock, and only then the mailbox row, FOR UPDATE: the
     doorbell below updates that row, and two presses holding it shared would each wait on the
     other's share at their UPDATE. Taken exclusively here, the second press queues at the fence. */
  return withAccountTx(ctx, async (tx) => {
    const d = dialect(tx as unknown as Parameters<typeof dialect>[0]);
    let allowed: AllowSenderOutcome | undefined;
    if (sender !== null) {
      await lockAccountRuleKeys(tx as unknown as Tx, accountId);
      await fenceErased(tx as unknown as Tx, d, { accountId, mailboxId: args.mailboxId, mailboxLock: "update" });
      allowed = await allowSender(tx, accountId, sender, nowAt, args.allow?.pressedAt);
    } else {
      await fenceErased(tx as unknown as Tx, d, { accountId, mailboxId: args.mailboxId, mailboxLock: "update" });
    }
    const [row] = await tx.insert(junkRescues).values({
      accountId,
      mailboxId: args.mailboxId,
      // The junk path AS IT STANDS NOW, stored rather than re-derived at execution: a rescue names
      // one message in one place, and a discovery that re-points `junk_folder` between the press
      // and the cycle must not silently move the command's source folder with it.
      folder: box.junkFolder!,
      uidvalidity: BigInt(args.uidValidity),
      uid: args.uid,
      requestedAt: nowAt,
      updatedAt: nowAt,
    }).onConflictDoUpdate({
      target: [junkRescues.mailboxId, junkRescues.folder, junkRescues.uidvalidity, junkRescues.uid],
      // The SCHEDULE and its CLASS move together — `folder_state`'s rule: a class without its
      // schedule is a reason for nothing. `attempts` stays: see the function's own note.
      set: { status: "pending", nextAttemptAt: null, lastErrorClass: null, updatedAt: nowAt },
    }).returning({ id: junkRescues.id });

    // Ring the doorbell (`sync_requested_at`, mail 0049) IN THE SAME TRANSACTION: the worker's
    // ~3 s kick pass runs the rescue and then ingests the message's new INBOX UID. Best-effort is
    // no longer the right posture — a command recorded without a kick waits out the poll, and the
    // person is looking at "Will be moved to your inbox" while it does.
    await tx.update(mailboxes)
      .set({ syncRequestedAt: nowAt })
      .where(and(eq(mailboxes.id, args.mailboxId), eq(mailboxes.accountId, accountId)));

    await signalMailWorker(tx, accountId);
    return allowed !== undefined
      ? { status: "queued" as const, rescueId: row!.id, allowed }
      : { status: "queued" as const, rescueId: row!.id };
  });
}

/**
 * CLEAR A REFUSED "NOT JUNK": the person read the mail server's refusal and leaves the message in
 * Junk. A REFUSED command only — a pending one may be mid-move under the lease, and clearing it
 * could race the move. The delete is a compare-and-set on the status, so a re-press landing
 * between the read and the delete keeps its command. A reader clears nothing, as it rescues nothing.
 */
export async function dismissJunkRescue(
  deps: ApiDeps, ctx: ServiceContext, id: string,
): Promise<{ dismissed: true }> {
  const accountId = ctx.accountId;
  await requireFolders(deps, accountId);
  const [row] = await deps.db
    .select({ mailboxId: junkRescues.mailboxId })
    .from(junkRescues)
    .where(and(eq(junkRescues.id, id), eq(junkRescues.accountId, accountId)));
  if (!row) throw new ServiceError("not_found", 404, "no refused move to clear");
  await assertOrganizerRole(deps.db as unknown as Tx, dialect(deps.db), accountId, row.mailboxId);
  return withAccountTx(ctx, async (tx) => {
    const gone = await tx.delete(junkRescues)
      .where(and(eq(junkRescues.id, id), eq(junkRescues.accountId, accountId), eq(junkRescues.status, "refused")))
      .returning({ id: junkRescues.id });
    if (gone.length === 0) throw new ServiceError("conflict", 409, "that move is still being made on your mail server");
    return { dismissed: true as const };
  }, { mailboxId: row.mailboxId });
}

/* ══════════════════════════════════════════════════════════════════════════════════════════
   THE ONE-TIME SWEEP OFFER (FOLDERS-SPEC.md §16.1) — preview and press. Database only.
   The worker executes; see the module header and `apps/worker/src/junk-sweep.ts`.
   ══════════════════════════════════════════════════════════════════════════════════════════ */

export interface JunkSweepMailbox {
  id: string;
  address: string;
  /** Messages still physically in `ohmail/Quarantine` for this mailbox — what a press would move. */
  candidates: number;
  /** Whether a native \Junk is known for this mailbox — without one, nothing can move. */
  hasJunkFolder: boolean;
  /** A press is recorded and the worker has not consumed it yet. */
  pending: boolean;
}

/** The most held ids one preview answers — the newest; `truncated` says when there were more. */
export const JUNK_HELD_MAX = 500;

/**
 * The mirror letters sitting in `ohmail/Quarantine` that are desired there: what the Screener's
 * shelf lists beside the Junk window. A letter filed into the provider's Junk keeps its place in
 * the Spam pile and its `folder` on the wire, so the client cannot tell the two apart itself.
 */
export interface JunkHeld { ids: string[]; truncated: boolean }

export interface JunkSweepPreview {
  mailboxes: JunkSweepMailbox[];
  /** Candidates across the mailboxes that CAN move (have a junk folder) — the offer's number. */
  movable: number;
  /** Any mailbox has a press outstanding. */
  pending: boolean;
  /** A sweep queued by an older version needs confirmation of a fresh preview. */
  confirmationRequired: boolean;
  /** Account-bound fingerprint of the exact movable IDs and their destination mailboxes. */
  confirmation: string;
  /** Every mailbox not stood down, opted-out and Junk-less ones included, newest first. */
  held: JunkHeld;
}

/**
 * The held ids over the sweep's own predicate, per mailbox, merged newest first and capped. Newest
 * by the store's arrival key (the order the client mirror is cut by), never `created_at`: an
 * imported pile is ingested newest first, so ingest time runs opposite to the letters' dates.
 */
async function heldInQuarantine(deps: ApiDeps, accountId: string): Promise<JunkHeld> {
  const boxes = await junkMailboxesOf(deps, accountId);
  const key = dialect(deps.db).arrivalKey(sql`${messages.date}`, sql`${messages.arrivedAt}`).mapWith(messages.date) as SQL<Date>;
  const found: Array<{ id: string; at: number }> = [];
  for (const b of boxes) {
    const rows = await deps.db
      .select({ id: messages.id, at: key })
      .from(messages)
      .innerJoin(folderState, eq(folderState.messageId, messages.id))
      .where(junkSweepCandidateWhere(accountId, b.id))
      .orderBy(desc(key), desc(messages.id))
      .limit(JUNK_HELD_MAX + 1);
    for (const r of rows) found.push({ id: r.id, at: new Date(r.at).getTime() });
  }
  found.sort((x, y) => y.at - x.at || (x.id < y.id ? 1 : x.id > y.id ? -1 : 0));
  return { ids: found.slice(0, JUNK_HELD_MAX).map((r) => r.id), truncated: found.length > JUNK_HELD_MAX };
}

/**
 * The dry run the offer shows — per connected, PARTICIPATING mailbox, the pile's size and whether
 * it can move. One count per mailbox over the sweep's own predicate (`junkSweepCandidateWhere`,
 * shared with the worker's pass so the number offered is the number moved), one mailbox read; no
 * dial, no write. A mailbox switched off under "Use folders" (§17, `folders_disabled_at`) is
 * absent from the answer and can therefore never be stamped: an opted-out mailbox performs no
 * move and no IMAP write on the feature's account.
 */
export async function junkSweepPreview(deps: ApiDeps, accountId: string): Promise<JunkSweepPreview> {
  await requireFolders(deps, accountId);
  const { mailboxes, movable, pending, confirmationRequired, confirmation } = await readSweepCandidates(deps.db as unknown as Tx, accountId);
  return { mailboxes, movable, pending, confirmationRequired, confirmation, held: await heldInQuarantine(deps, accountId) };
}

const SWEEP_CONFIRMATION_VERSION = 2;

const sweepMailboxes = (accountId: string) =>
  and(eq(mailboxes.accountId, accountId), isNull(mailboxes.erasedAt));

async function readSweepCandidates(db: Tx, accountId: string) {
  const boxes = await db
    .select({
      id: mailboxes.id, address: mailboxes.address, junkFolder: mailboxes.junkFolder,
      requestedAt: passMark("junk_sweep", "requestedAt", accountId, mailboxes.id),
      noticedAt: passMark("junk_sweep", "doneAt", accountId, mailboxes.id),
      legacy: mailboxes.junkSweepRequestedAt,
      status: mailboxes.status, foldersDisabledAt: mailboxes.foldersDisabledAt,
    })
    .from(mailboxes)
    .where(sweepMailboxes(accountId))
    .orderBy(mailboxes.id);

  const targets: Array<{ mailboxId: string; folder: string; ids: string[] }> = [];
  const out: JunkSweepMailbox[] = [];
  const notices: Array<{ mailboxId: string; legacy: Date | null; noticedAt: Date | null }> = [];
  for (const box of boxes) {
    if (box.legacy !== null || box.noticedAt !== null) {
      notices.push({ mailboxId: box.id, legacy: box.legacy, noticedAt: box.noticedAt });
    }
    if (box.status === "disabled" || box.foldersDisabledAt !== null) continue;
    const from = db.select({ id: messages.id })
      .from(messages)
      .innerJoin(folderState, eq(folderState.messageId, messages.id))
      .where(junkSweepCandidateWhere(accountId, box.id));
    const candidates = await from.orderBy(messages.id);
    if (box.junkFolder !== null && candidates.length > 0) {
      targets.push({ mailboxId: box.id, folder: box.junkFolder, ids: candidates.map(({ id }) => id) });
    }
    out.push({
      id: box.id, address: box.address, candidates: candidates.length,
      hasJunkFolder: box.junkFolder !== null, pending: box.requestedAt !== null,
    });
  }
  // Retirement copies the stamp into doneAt. A preview naming that revision stays valid
  // through the worker's move between the two fields.
  const revisions = notices.map(({ mailboxId, legacy, noticedAt }) => [mailboxId, (legacy ?? noticedAt)?.toISOString()]);
  return {
    mailboxes: out,
    movable: targets.reduce((n, target) => n + target.ids.length, 0),
    pending: out.some((box) => box.pending),
    confirmationRequired: notices.length > 0,
    notices,
    confirmation: createHash("sha256")
      .update(JSON.stringify([SWEEP_CONFIRMATION_VERSION, accountId, targets, revisions])).digest("base64url"),
    targets,
  };
}

/** Record the exact, still-current preview under the organizer's mailbox lock. */
export async function requestJunkSweep(deps: ApiDeps, ctx: ServiceContext, confirmation: string): Promise<JunkSweepPreview> {
  const { accountId } = ctx;
  await requireFolders(deps, accountId);
  await withAccountTx(ctx, async (tx) => {
    // The legacy writer and retirement both update the mailbox. Read the notice in a
    // separate statement after taking those locks, so a wait sees the committed revision.
    await dialect(tx).forUpdate(tx.select({ id: mailboxes.id }).from(mailboxes)
      .where(sweepMailboxes(accountId)).orderBy(mailboxes.id));
    const preview = await readSweepCandidates(tx, accountId);
    if (preview.pending || confirmation !== preview.confirmation) {
      throw new ServiceError("stale_junk_sweep", 409, "read a fresh Quarantine preview before confirming");
    }
    if (preview.targets.length === 0) {
      throw new ServiceError("nothing_to_sweep", 409, "there is nothing left in ohmail/Quarantine to move");
    }
    const at = ctx.now();
    const targets = new Map(preview.targets.map((target) => [target.mailboxId, target]));
    const notices = new Map(preview.notices.map((notice) => [notice.mailboxId, notice]));
    // Both the transition and a fresh confirmation take each mailbox before its pass row.
    for (const mailboxId of [...new Set([...targets.keys(), ...notices.keys()])].sort()) {
      const target = targets.get(mailboxId);
      const notice = notices.get(mailboxId);
      if (target) await assertOrganizerRole(tx, dialect(tx), accountId, mailboxId);
      if (notice?.legacy != null) await retireLegacyJunkSweep(tx, accountId, mailboxId, notice.legacy);
      if (target) {
        const { folder, ids } = target;
        const rows = await tx.update(mailboxes).set({ syncRequestedAt: at })
          .where(and(eq(mailboxes.accountId, accountId), eq(mailboxes.id, mailboxId),
            eq(mailboxes.junkFolder, folder), isNull(mailboxes.foldersDisabledAt), ne(mailboxes.status, "disabled"),
          )).returning({ id: mailboxes.id });
        if (rows.length === 0 || !await queueJunkSweep(tx, accountId, mailboxId, { id: randomUUID(), ids, folder }, at)) {
          throw new ServiceError("stale_junk_sweep", 409, "read a fresh Quarantine preview before confirming");
        }
      } else {
        const noticedAt = notice?.legacy ?? notice?.noticedAt;
        if (noticedAt != null) await clearLegacyJunkSweepNotice(tx, accountId, mailboxId, noticedAt);
      }
    }
    if (targets.size) await signalMailWorker(tx, accountId);
  }, { lock: "update" });
  return junkSweepPreview(deps, accountId);
}

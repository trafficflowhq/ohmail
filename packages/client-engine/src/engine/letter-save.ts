import type { EngineDraft, EngineMutation } from "@ohmail/wire";

/**
 * WHAT THE ACCOUNT HOLDS OF A LETTER, AND WHAT IT IS STILL OWED. One rule for every draft save:
 *
 *  · HELD is what the server confirmed: a row, and the version it left there (`made`).
 *  · OWED is the newest words, the queued mutation. A later save replaces them, it never joins them, and they
 *    are the only words that go on the wire: words a person took back never reach the account late.
 *  · OPEN is a save that left and was not answered. It is remembered by its KEY and never sent again. When the
 *    newest words are refused, the server is asked by that key whether the save arrived and which version it left.
 *
 * A synced row says whose save it is (`savedBy`): one of this letter's, or somebody else's, which is never written
 * over. For its own the receipts are asked as well: a later save may have arrived since that sync.
 */
export type DraftSave = Extract<EngineMutation, { kind: "draft_save" }>;

export interface MadeRow { id: string; revision: string | null }
/** One letter's ledger, shared by every save of it that this engine still carries. */
export interface LetterLedger {
  /** Its create left and was not answered: since when, with which words first, and whether with others after them. */
  create?: { at: number; words: DraftSave; more?: true };
  /** The keys of its edits that left and were not answered, oldest first: the ones the server is asked about. */
  edits?: string[];
  /** Keys of more such edits than are asked about: a version is still known as this letter's by them (`savedBy`). */
  past?: string[];
  /** Keys of its saves that are open no more: a synced row one of them wrote is this letter's, and behind `made`. */
  done?: string[];
  made?: MadeRow;
  /** The Idempotency-Key of its create once it went on as a draft of its own. */
  wireKey?: string;
  /** A key no request of this letter used: what a released version saves the newest words under ({@link letterRecord}). */
  spare?: string;
  /** A Send that carries this letter waits beside it. */
  sends?: true;
}

/** What an update leaves to its row when it does not name it, and the value that clears it. */
const CLEARED = {
  attachmentNames: [], forwardSources: [], forwardOfMessageId: null, forwardParts: null, replyAlternate: null,
} as const satisfies { [K in keyof DraftSave]?: DraftSave[K] };
type LeftField = keyof typeof CLEARED;
const LEFT = Object.keys(CLEARED) as LeftField[];
/** Nothing said, or said to be none. An empty `forwardParts` says "none of the files", which is not "all" (`null`). */
const unset = (f: LeftField, v: unknown): boolean =>
  v === undefined || v === null || (f !== "forwardParts" && Array.isArray(v) && v.length === 0);
/** Edits asked for; past it the first and the latest stay. The first is the last one that left with a connection. */
const EDITS_KEPT = 8;
/** Edits a version is recognised by, a long time without a connection included. */
const PAST_KEPT = 200;
/** Saves answered or told since that a synced row may still stand at. */
const DONE_KEPT = 32;

/** The save of a letter that has no row on the account yet. */
export const firstSaveOf = (m: EngineMutation): m is DraftSave => m.kind === "draft_save" && m.draftId === null;

/** The same words, recipients and files, whatever row or version the two name. */
export function sameLetter(a: DraftSave, b: DraftSave): boolean {
  const said = (m: DraftSave): string => JSON.stringify([
    m.mailboxId ?? null, m.subject, m.body, m.html ?? null, m.to, m.cc, m.bcc,
    ...LEFT.map((f) => (unset(f, m[f]) ? null : m[f])),
    // The source is part of a create's identity: a letter born of a discard is not the same
    // letter as one born without it, however alike their words.
    m.filesOf ?? null,
  ]);
  return a === b || said(a) === said(b);
}

/** The newest words, written on the row and version the account named. A first save says "none" by leaving a field out. */
export function onItsRow(m: DraftSave, made: MadeRow | undefined): DraftSave {
  if (made === undefined) return m;
  const cleared = m.draftId === null ? LEFT.filter((f) => m[f] === undefined) : [];
  // The create named the discarded draft's files; the row's own save never may.
  const { filesOf: _source, ...words } = m;
  return {
    ...words, draftId: made.id, ...(made.revision !== null ? { ifContentRevision: made.revision } : {}),
    ...Object.fromEntries(cleared.map((f) => [f, CLEARED[f]])),
  };
}

/** Where the server keeps the receipt of the save under this key (`draftSaveReceipt` there). */
export const saveReceipt = (key: string): string => `save:${key}`;

/** A save that leaves now under `key`, and may stay without an answer. */
export function opened(l: LetterLedger, save: DraftSave, key: string, at: number, uuid: () => string): void {
  if (save.draftId === null) {
    l.create ??= { at, words: save };
    if (!sameLetter(l.create.words, save)) l.create.more = true;
    l.spare ??= uuid();
    return;
  }
  const edits = (l.edits ??= []);
  if (!edits.includes(key)) edits.push(key);
  if (edits.length > EDITS_KEPT) l.past = [...(l.past ?? []), ...edits.splice(1, 1)].slice(-PAST_KEPT);
}
/** The save under `key` was answered: neither it nor anything before it is open any more. */
export function settled(l: LetterLedger, key: string): void {
  delete l.create;
  const at = l.edits?.indexOf(key) ?? -1;
  // The past ones left after the first and before the others.
  const over = [...(l.edits?.[0] !== key ? l.past ?? [] : []), ...(l.edits?.slice(0, at + 1) ?? [])];
  if (over.length > 0) l.done = [...(l.done ?? []), ...over].slice(-DONE_KEPT);
  if (l.edits?.[0] !== key) delete l.past;
  const later = l.edits?.slice(at + 1) ?? [];
  if (later.length > 0) l.edits = later;
  else delete l.edits;
}
/** A receipt named the version its saves left: none of them is open any more, and each stays known as its own. */
export function closed(l: LetterLedger): void {
  const over = [...(l.past ?? []), ...(l.edits ?? [])];
  if (over.length > 0) l.done = [...(l.done ?? []), ...over].slice(-DONE_KEPT);
  delete l.edits; delete l.past;
}

/**
 * AN EDIT IN PLACE OF AN OLDER ONE that waits: what the newer one leaves to the row is what the older one
 * was about to write there, so it is carried and never lost with it.
 */
export function inPlaceOf(older: DraftSave, newer: DraftSave): DraftSave {
  if (newer.draftId === null || older.draftId === null) return newer;
  const carried = LEFT.filter((f) => newer[f] === undefined && older[f] !== undefined);
  return carried.length === 0 ? newer : { ...newer, ...Object.fromEntries(carried.map((f) => [f, older[f]])) };
}

/** A first save the account may have carried out: its row has to go with the letter it was taken back from. */
export const rowMayStand = (p: { mutation: EngineMutation; letter?: LetterLedger }): boolean =>
  firstSaveOf(p.mutation) && (p.letter?.create !== undefined || p.letter?.made !== undefined);

/** The ledger's fields on a disk row, beside the letter's own key and form where the row carries others. */
export interface StoredLedger extends Pick<LetterLedger, "create" | "edits" | "past" | "done" | "made" | "wireKey" | "spare"> {
  letterKey?: string;
  /** The row carries the update of a letter that is still a first save to its editor. */
  first?: true;
  /** The newest words, where the row carries the ones its key was used with. */
  newest?: DraftSave;
}
export function ledgerOf(l: LetterLedger | undefined): StoredLedger {
  return {
    ...(l?.create !== undefined ? { create: l.create } : {}),
    ...(l?.edits !== undefined ? { edits: [...l.edits] } : {}),
    ...(l?.past !== undefined ? { past: [...l.past] } : {}),
    ...(l?.done !== undefined ? { done: [...l.done] } : {}),
    ...(l?.made !== undefined ? { made: l.made } : {}),
    ...(l?.wireKey !== undefined ? { wireKey: l.wireKey } : {}),
    ...(l?.spare !== undefined ? { spare: l.spare } : {}),
  };
}

/**
 * THE LETTER AS A DISK ROW, READ BY A RELEASED VERSION TOO, which knows `key` and `mutation` alone. While its
 * create's key may have been used for other words, that version would be refused the newest ones: it finds them as
 * an edit of the row, where the row is known, or as a create of their own. Not while a Send waits: that carries the
 * newest words onto the draft its key names, so the row says what made that draft, and nothing of the letter is left
 * beside it to be sent again.
 */
export function letterRecord(p: { key: string; mutation: EngineMutation; letter?: LetterLedger }): StoredLedger & { key: string; mutation: EngineMutation } {
  const { key, mutation: m, letter: l } = p;
  if (m.kind !== "draft_save" || l === undefined) return { key, mutation: m };
  if (m.draftId !== null) return { key, mutation: m, ...ledgerOf(l) };
  if (l.made !== undefined) return { key, mutation: onItsRow(m, l.made), first: true, ...ledgerOf(l) };
  const used = l.create !== undefined && (l.create.more === true || !sameLetter(l.create.words, m));
  const wire = used && l.sends !== true && l.spare !== undefined ? l.spare : l.wireKey ?? key;
  const made = used && l.sends === true ? l.create!.words : m;
  return { key: wire, mutation: made, ...(made !== m ? { newest: m } : {}), ...(wire !== key ? { letterKey: key } : {}), ...ledgerOf(l) };
}

type StoredLetter = { id: string; key: string; at: number; mutation: EngineMutation } & StoredLedger;
/** The key its editor knows a stored letter by. */
export const letterKeyOf = (e: { key: string; letterKey?: string }): string => e.letterKey ?? e.key;
/** A stored letter as this version holds it: its own key, and a first save as one. */
export function letterOf<E extends StoredLetter>(e: E): E {
  if (e.mutation.kind !== "draft_save" || (e.letterKey === undefined && e.first !== true && e.newest === undefined)) return e;
  const { ifContentRevision: _version, ...words } = e.mutation;
  return { ...e, key: letterKeyOf(e), mutation: e.newest ?? (e.first === true ? { ...words, draftId: null } : e.mutation) };
}
/** The key a save of this letter goes under: its create's own; for an edit one no other words went under, so its receipt is exact. */
export const wireKeyOf = (p: { id: string; key: string; letter?: LetterLedger }, save: DraftSave): string =>
  save.draftId === null ? p.letter?.wireKey ?? p.key : p.id;
/** Its ledger: nothing says whether the words on the row left before the app ended, so they count as open. */
export function restoredLedger(e: StoredLetter): LetterLedger | undefined {
  if (e.mutation.kind !== "draft_save") return undefined;
  const { create, made, edits, past, done, wireKey, spare } = e;
  const l: LetterLedger = {
    ...(typeof create?.at === "number" && create.words?.kind === "draft_save" ? { create: { ...create } } : {}),
    ...(made !== undefined && typeof made.id === "string" ? { made } : {}),
    ...(Array.isArray(edits) ? { edits: edits.filter((k) => typeof k === "string") } : {}),
    ...(Array.isArray(past) ? { past: past.filter((k) => typeof k === "string") } : {}),
    ...(Array.isArray(done) ? { done: done.filter((k) => typeof k === "string") } : {}),
    ...(wireKey !== undefined ? { wireKey } : {}), ...(spare !== undefined ? { spare } : {}),
  };
  const save = onItsRow(e.mutation, l.made);
  opened(l, save, wireKeyOf({ ...e, letter: l }, save), e.at, () => `${e.id}-spare`);
  return l;
}

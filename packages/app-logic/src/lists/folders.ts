/**
 * THE FOLDER TREE — pure derivations for the rail's Folders group and every other surface that
 * lists the mailbox's own folders (FOLDERS-SPEC.md §14/§15; the clickable prototype is the
 * interaction reference and these mirror its verified helpers one for one).
 *
 * Everything here is derived per render from the mirror's `folder` entities and messages —
 * no stored tree, no cached counts. The server owns the hierarchy (it is the IMAP hierarchy);
 * the canonical `/`-joined path is the one spelling everything joins on.
 */

import type { EngineMessage, FolderEntity } from "@ohmail/wire";
import type { TailVerdict } from "./older-mail.js";
import { activeFormatLocale } from "../text/format-words.js";

/** The last path segment — what a tree row shows for its label. */
export function folderLeafOf(path: string): string {
  const parts = path.split("/").filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

/** The parent path, or `null` for a root. */
export function folderParentOf(path: string): string | null {
  const i = path.lastIndexOf("/");
  return i === -1 ? null : path.slice(0, i);
}

/** Is `path` strictly inside `of`'s subtree? */
export function isFolderDescendant(path: string, of: string): boolean {
  return path.startsWith(of + "/");
}

/**
 * Above this many ROOT folders a list stops rendering whole: type-to-filter + the first
 * {@link FOLDER_FILTER_AT} roots + a "Show all N…" expander whose full list scrolls in its own
 * region (spec §15 — the 240-root mailbox decision).
 */
export const FOLDER_FILTER_AT = 12;

export interface FolderTreeRow {
  folder: FolderEntity;
  /** 0 for a root; children indent one step under their parent. */
  depth: number;
}

/**
 * One mailbox's folders as the tree they already are on the server: parents before children,
 * SIBLINGS ALPHABETICAL — numeric-aware, case-insensitive (`"Steuern 2009"` before
 * `"Steuern 2010"`). At hundreds of folders the alphabet is the only order a user can predict,
 * and the order a LIST response arrives in is not one the user chose (spec §15, decided).
 *
 * A path whose parent row does not exist renders as a ROOT — IMAP allows children of
 * non-existent mailboxes, and the passive read keeps whatever shape the server reports.
 */
export function folderTree(folders: readonly FolderEntity[]): FolderTreeRow[] {
  // One collator for the whole sort: typing in All folders compares names on every keystroke,
  // and building a collator per comparison is what made a 240-root mailbox cost milliseconds.
  // The interface's language, not the device's — the same rule the Search place picker follows.
  const collator = new Intl.Collator(activeFormatLocale(), { numeric: true, sensitivity: "base" });
  const all = [...folders].sort((a, b) => collator.compare(a.name, b.name));
  const names = new Set(all.map((f) => f.name));
  // Bucketed once up front: the walk asks the map instead of every folder about every parent.
  const children = new Map<string, FolderEntity[]>();
  for (const f of all) {
    const p = folderParentOf(f.name);
    if (p === null) continue;
    const bucket = children.get(p);
    if (bucket) bucket.push(f);
    else children.set(p, [f]);
  }
  const out: FolderTreeRow[] = [];
  const walk = (f: FolderEntity, depth: number): void => {
    out.push({ folder: f, depth });
    for (const c of children.get(f.name) ?? []) walk(c, depth + 1);
  };
  for (const f of all) {
    const p = folderParentOf(f.name);
    if (p === null || !names.has(p)) walk(f, 0);
  }
  return out;
}

/**
 * FIRST LEVEL ONLY BY DEFAULT — the OPENED-set walk (spec §15). A branch renders its children
 * only when the user has opened it, and the state is a set of opened keys rather than a
 * closed-set: the default needs no per-folder seeding (a folder never touched has no entry
 * anywhere), and a branch the user opens stays open.
 */
export function visibleFolderRows(
  tree: readonly FolderTreeRow[],
  isOpen: (path: string) => boolean,
  hasChildren: (path: string) => boolean,
): FolderTreeRow[] {
  const out: FolderTreeRow[] = [];
  let hideUnder: string | null = null;
  for (const row of tree) {
    if (hideUnder !== null) {
      if (isFolderDescendant(row.folder.name, hideUnder)) continue;
      hideUnder = null;
    }
    out.push(row);
    if (hasChildren(row.folder.name) && !isOpen(row.folder.name)) hideUnder = row.folder.name;
  }
  return out;
}

/**
 * Per-folder unread, ONE pass over the mirror — the derivation tag counts already use, and the
 * spec's "no server-side count column" decision (§4): a stored count is a cache that lies
 * during sync, and the mirror holds every header. Keys are `mailboxId|path`, because folders
 * are mailbox-scoped and two mailboxes may both have a `Projects`.
 */
export function folderUnreadCounts(messages: readonly EngineMessage[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const m of messages) {
    if (!m.unread) continue;
    const key = `${m.mailboxId}|${m.folder}`;
    out.set(key, (out.get(key) ?? 0) + 1);
  }
  return out;
}

/**
 * A COLLAPSED parent's badge: its own unread PLUS every hidden descendant's — collapsing must
 * never hide unread truth (spec §15, decided; the rail's counts are the product's honesty
 * surface). Expanded, every folder shows its own count again, so the total is counted exactly
 * once whichever way the branch stands. A descendant whose parent row is missing (IMAP allows
 * it) renders as its own root beside the branch, so only CONNECTED descendants join the badge —
 * otherwise the rail would show the same mail twice.
 */
export function folderUnreadDeep(
  mailboxId: string,
  path: string,
  counts: ReadonlyMap<string, number>,
  folders: readonly FolderEntity[],
): number {
  let names: Set<string> | null = null;
  const connected = (name: string): boolean => {
    for (let p = folderParentOf(name); p !== null && p !== path; p = folderParentOf(p)) {
      names ??= new Set(folders.filter((f) => f.mailboxId === mailboxId).map((f) => f.name));
      if (!names.has(p)) return false;
    }
    return true;
  };
  let n = counts.get(`${mailboxId}|${path}`) ?? 0;
  for (const f of folders) {
    if (f.mailboxId !== mailboxId || !isFolderDescendant(f.name, path)) continue;
    const unread = counts.get(`${mailboxId}|${f.name}`) ?? 0;
    if (unread > 0 && connected(f.name)) n += unread;
  }
  return n;
}

/**
 * The ONE filter predicate every folder filter uses: a case-insensitive substring of the FULL
 * canonical path — which contains the leaf, so leaf queries match, and path queries like
 * `"projects/"` reach children a leaf-only match would miss (spec §15; the prototype watched a
 * leaf-only mutation of this go red).
 */
export function folderMatches(path: string, query: string): boolean {
  const p = path.toLowerCase();
  const q = query.toLowerCase();
  if (p.includes(q)) return true;
  // A keyboard-typed umlaut and the server's spelling can differ in encoding; NFC on both
  // lets either meet the other.
  return p.normalize("NFC").includes(q.normalize("NFC"));
}

/**
 * THE FOLDER TAIL'S PER-ROW VERDICT — the reach-past's overlap predicate, pure so every branch is testable
 * (`older-mail.ts`'s `suppress` documents what each verdict does to the latch).
 * · the mirror does not hold the message → `"show"` (evicted, or genuinely older); where the store's last word on it is
 *   known, that word decides: in this folder `"here"`, elsewhere `"ban"`;
 */

/**
 * · no folder scope, or the folder ENTITY absent from the mirror (the flag mid-toggle over an open URL) → `"hold"`:
 *   out of the tail, latches untouched — NOTHING is judged while the scope itself is not readable. An earlier
 *   revision judged the gap from the entity's last-known name; review retired it, because any move sequence that ends
 *   in a window prune before the entity returns erases its own evidence, and every policy that keeps latch state
 *   across the gap tells a lie in one direction or the other. The gap's END is the answer instead: the caller bumps
 *   the hook's `scopeEpoch` when the entity returns, dropping pages and latches so the tail re-earns its rows from
 *   the server;
 */

/**
 * · the entity is PRESENT → the mirror's full word: in this folder `"hide"` (clears a latch — an observed return),
 *   elsewhere `"ban"` (an observed leave, latched).
 */
export function folderTailVerdict(
  m: EngineMessage | undefined,
  folderId: string | undefined,
  entity: FolderEntity | undefined,
  /** The row as the store last told it, where the mirror holds none. */
  told?: EngineMessage,
): TailVerdict {
  if (m === undefined && told !== undefined) {
    const verdict = folderTailVerdict(told, folderId, entity);
    return verdict === "hide" ? "here" : verdict;
  }
  if (m === undefined) return "show";
  if (!folderId || !entity) return "hold";
  return m.mailboxId === entity.mailboxId && m.folder === entity.name ? "hide" : "ban";
}

/**
 * One mailbox, reduced to what {@link junkFolderSaid} reads — structural, so the mobile twin and
 * every test can pass their own row shape.
 */
export interface JunkBearingRow {
  id?: string;
  /**
   * The lifecycle status; `"disabled"` is another organizer's mailbox and is not this account's
   * to speak for. `null`/absent is "the wire named none", which is not disabled — the phone's
   * roster reader spells it that way and the browser's facts always carry a string.
   */
  status?: string | null;
  /** `MailboxDTO.junkFolder` — the provider's own Junk path, or null/absent when there is none to name. */
  junkFolder?: string | null;
}

/**
 * WHAT TO SAY ABOUT THE PROVIDER'S JUNK FOLDER, or `null` for "say nothing".
 *
 * ohmail never mirrors the provider's `\Junk` (`PASSIVE_EXCLUDED_SPECIAL_USE`), so mail the mail
 * server filed as junk is in no list and no search here — and the person hunting for it can only
 * be pointed at the right place if the sentence NAMES it, since every provider calls it something
 * else. `{ named }` is the leaf every naming mailbox agrees on; `"unnamed"` is an account whose
 * mailboxes disagree (Gmail's `Spam` beside iCloud's `Junk`), where one name would be wrong for
 * somebody and a list is not a sentence. `null` covers every absence alike — no Junk folder, no
 * attach yet, an API older than the field — because all three mean there is nothing to assert.
 */
export function junkFolderSaid(mailboxes: readonly JunkBearingRow[]): { named: string } | "unnamed" | null {
  const facts = junkFolderFacts(mailboxes);
  return typeof facts === "object" && facts !== null ? { named: facts.named } : facts;
}

/** A single provider path must cover every active mailbox without including an ordinary folder. */
export function junkFolderFacts(
  mailboxes: readonly JunkBearingRow[],
  folders: readonly Pick<FolderEntity, "name" | "mailboxId">[] = [],
): { named: string; path?: string } | "unnamed" | null {
  const paths = new Set<string>();
  const active = mailboxes.filter((m) => m.status !== "disabled");
  for (const { junkFolder: path } of active) {
    if (typeof path === "string" && path.trim() !== "") paths.add(path);
  }
  const leaves = new Set([...paths].map(folderLeafOf));
  if (leaves.size === 0) return null;
  if (leaves.size !== 1) return "unnamed";
  const named = [...leaves][0]!;
  const path = [...paths][0]!;
  const providerIds = new Set(mailboxes.filter((m) => m.junkFolder === path).map((m) => m.id));
  const mixed = folders.some((f) => f.name === path && !providerIds.has(f.mailboxId));
  return paths.size === 1 && active.every((m) => m.junkFolder === path) && !mixed
    ? { named, path }
    : { named };
}

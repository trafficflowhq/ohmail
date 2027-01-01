/**
 * A FOLDER, LIVE: what a folder's seat calls once (`packages/app/src/folder/Seat.tsx`), and what the rail's Folders
 * group reads for the frame's life (`useFolderRailLive`). The mailbox's own folders stand only while the account
 * uses folders (the consent row's `foldersEnabled`): with folders off there is no folder to open and no group.
 *
 * A folder's letters are the ones the ground presents in it, in its mailbox, newest first in two groups (the model's).
 * A letter's Move into another of its mailbox's folders is the one act `moveIntoFolder` sends through the frame's
 * seam, offered over the folders `foldersToMoveInto` reads (never Junk, never where it is).
 * The device mirror paints first. The older-mail hook holds the remaining pages for this Folder visit.
 * Under the list's own words what it holds narrows at once, and the server is asked for every letter of the folder they
 * find (`lists/whole-find`); another folder is another list, whose field starts empty.
 */
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { storeInstantOf, storeKeyOf } from "@ohmail/client-engine";
import type { EngineMessage, FolderEntity } from "@ohmail/wire";
import { useConsent } from "../consent/consent-row.js";
import { atStamp, useDerivedVersion, useEngine, useSyncStatus } from "../engine/context.js";
import { folderTailVerdict } from "../lists/folders.js";
import { useOlderMail } from "../lists/older-mail.js";
import { useFiltering, useQuickLetters, useQuickStore } from "../lists/quick-find.js";
import { useWholeFind, WHOLE_FIND_PAGE } from "../lists/whole-find.js";
import type { PlaceLiveArgs } from "../lists/place-live.js";
import { useMailState } from "../mail-state/mail-state-binding.js";
import { usePlaceListFeed, usePlaceListKeys, type PlaceListLiveOwn } from "../place-list/live.js";
import { useStableCallback } from "../press/stable-callback.js";
import { usePresented } from "../reading/presented-mirror.js";
import { useDayClock } from "../session/day-clock.js";
import { stampOver } from "../text/format.js";
import { useFolderList, type FolderModel, type FolderMove } from "./model.js";
import { foldersToMoveInto, moveIntoFolder, type FolderMoveWords } from "./move.js";

/** What only a folder's seat can read. */
export interface FolderLiveOwn extends PlaceListLiveOwn {
  /** The zone the reader's clock runs in. */
  readonly zone: string;
  /** What a move into a folder says, in the folder place's own words. */
  readonly moveWords: FolderMoveWords;
}

const NO_FOLDERS: readonly FolderEntity[] = [];

/** The mailbox's folders as the mirror holds them, while the account uses folders; none while it does not. */
function useFolders(): readonly FolderEntity[] {
  const engine = useEngine();
  const derived = useDerivedVersion();
  const { foldersEnabled } = useConsent(); // throws where no ground stands above
  return useMemo(
    () => (foldersEnabled ? atStamp(derived, engine.read().list<FolderEntity>("folder")) : NO_FOLDERS),
    [engine, derived, foldersEnabled],
  );
}

export function useFolderLive(args: PlaceLiveArgs, own: FolderLiveOwn): FolderModel {
  const presented = usePresented(); // throws where no ground stands above
  const engine = useEngine();
  const derived = useDerivedVersion();
  const now = useDayClock(null, own.zone);
  const folders = useFolders();
  const folderId = args.route.sub;
  const folder = folderId === null ? null : (folders.find((f) => f.id === folderId) ?? null);
  const messages = useMemo(
    () =>
      folder === null
        ? []
        : atStamp(
            derived,
            presented
              .list<EngineMessage>("message")
              .filter((m) => m.mailboxId === folder.mailboxId && m.folder === folder.name),
          ),
    [presented, derived, folder],
  );
  const below = useMemo(() => {
    let oldest: EngineMessage | undefined;
    let earliest = Infinity;
    for (const message of messages) {
      const at = storeInstantOf(message);
      if (oldest === undefined || at < earliest || (at === earliest && message.id < oldest.id)) {
        oldest = message;
        earliest = at;
      }
    }
    return oldest === undefined ? undefined : storeKeyOf(oldest);
  }, [messages]);
  const older = useOlderMail(engine, "folder", derived, folder?.id, below, (id) => {
    if (engine.storePageRowGone?.(id) === true) return "ban";
    return folderTailVerdict(
      engine.read().get<EngineMessage>("message", id),
      folder?.id,
      folder ?? undefined,
      engine.storePageRowById?.(id),
    );
  });
  const { held } = args.press.deleting;
  const tail = useMemo(() => older.items.filter((message) => !held.has(message.id)), [older.items, held]);
  const surface = useMemo(() => [...messages, ...tail], [messages, tail]);
  const found = useFolderFind(folder, surface, held, older.available);
  const feed = usePlaceListFeed(args, own, found.surface);
  const probe =
    folder !== null &&
    messages.length === 0 &&
    older.available &&
    !older.pending &&
    !older.loading &&
    !older.exhausted &&
    older.error === null &&
    older.items.length === 0;
  const { loadMore } = older;
  const probed = useRef<string | null>(null);
  useEffect(() => {
    if (probed.current !== folder?.id) probed.current = null;
    if (!probe || folder === null || probed.current === folder.id) return;
    probed.current = folder.id;
    loadMore();
  }, [folder, probe, loadMore]);
  const { commands } = args;
  const move = useFolderMove(args, own.moveWords);
  const { mailboxes } = useMailState();
  const ownJunk = mailboxes?.find(({ id }) => id === folder?.mailboxId)?.junkFolder;
  const model = useFolderList({
    ...feed.list,
    /* A folder opens no letter on arrival: its list stands alone until a row is chosen. */
    arrival: "rest",
    folder,
    folderId,
    folders,
    openFolder: useStableCallback((id: string) => commands.go({ place: "folder", sub: id })),
    messages: found.rows ?? messages,
    ...(found.rows === null ? { older, tail } : {}),
    find: found.find,
    ...(found.rows === null ? {} : { wholeCount: found.surface.length }),
    settled: feed.settled,
    owed: feed.owed,
    stamp: useMemo(() => stampOver(now), [now]),
    move,
    junk: folder !== null && folder.name === ownJunk,
  });
  usePlaceListKeys(model.list, own);
  return model;
}

/**
 * UNDER THE LIST'S WORDS: the folder's letters this device holds narrow at once, and every letter of the folder the
 * server finds for them joins, this device's own row standing for it where it holds one (and none that has left the
 * folder). `rows` is null while no words stand; `surface` is every row a verb may act on.
 */
function useFolderFind(
  folder: FolderEntity | null,
  surface: readonly EngineMessage[],
  held: ReadonlySet<string>,
  serverHolds: boolean,
) {
  const engine = useEngine();
  const presented = usePresented();
  const derived = useDerivedVersion();
  const { quickList } = useQuickStore();
  const folderId = folder?.id ?? null;
  useLayoutEffect(() => {
    if (folderId !== null) quickList("folder", folderId);
  }, [folderId, quickList]);
  const filtering = useFiltering("folder");
  const local = useQuickLetters("folder", surface);
  const whole = useWholeFind<EngineMessage>(
    "folder",
    folderId ?? "",
    folder !== null && serverHolds
      ? (q, cursor) =>
          engine.listOlder("folder", {
            folderId: folder.id,
            q,
            limit: WHOLE_FIND_PAGE,
            ...(cursor ? { cursor } : {}),
          })
      : null,
  );
  const extra = useMemo((): { hits: EngineMessage[]; added: EngineMessage[] } => {
    if (!filtering || folder === null || whole.rows.length === 0) return { hits: [], added: [] };
    const byId = new Map(surface.map((m): [string, EngineMessage] => [m.id, m]));
    const seen = new Set(local.map((m) => m.id));
    const hits: EngineMessage[] = [];
    const added: EngineMessage[] = [];
    for (const r of whole.rows) {
      if (seen.has(r.id) || held.has(r.id)) continue;
      const own = atStamp(derived, presented.get<EngineMessage>("message", r.id));
      const chosen = own ?? byId.get(r.id) ?? engine.storePageRow(r);
      /* The check stands on the chosen row, so a stale move keeps a letter out, and a null is no row at all. */
      if (chosen === null || chosen.mailboxId !== folder.mailboxId || chosen.folder !== folder.name) continue;
      seen.add(r.id);
      hits.push(chosen);
      if (!byId.has(r.id)) added.push(chosen);
    }
    return { hits, added };
  }, [filtering, folder, whole.rows, surface, local, held, presented, derived, engine]);
  const rows = useMemo(() => (filtering ? [...local, ...extra.hits] : null), [filtering, local, extra]);
  const asking = filtering && !whole.local;
  return {
    rows,
    surface: useMemo(
      () => (extra.added.length === 0 ? surface : [...surface, ...extra.added]),
      [surface, extra],
    ),
    find: {
      filtering,
      pending: asking && !whole.done && local.length + extra.hits.length === 0,
      loading: asking && whole.loading,
      more: asking && !whole.done ? whole.more : null,
    },
  };
}

/**
 * A LETTER'S MOVE INTO ANOTHER FOLDER: the folders of its own mailbox it may go to, Junk and what lies under it left
 * out by the mailbox's own word for it (none offered until that word is known), and the one act a press sends, said
 * in the place's words. The move goes through the frame's one seam and its filing door; Undo is the engine's own way
 * back.
 */
function useFolderMove(args: PlaceLiveArgs, words: FolderMoveWords): FolderMove {
  const engine = useEngine();
  const { mailboxes: facts } = useMailState();
  const { press, report } = args;
  const into = useStableCallback((m: EngineMessage) => {
    /* Until the facts name the letter's mailbox, its word for its Junk is unknown: no folder is offered. */
    const told = facts?.find((f) => f.id === m.mailboxId);
    if (told === undefined) return [];
    return foldersToMoveInto(engine.verbRead(), m, { junkFolder: told.junkFolder ?? null });
  });
  const send = useStableCallback((source: string, m: EngineMessage, folder: FolderEntity) => {
    const read = engine.verbRead();
    const from = read.get<FolderEntity>("folder", source);
    const current = read.get<EngineMessage>("message", m.id);
    if (
      from === undefined ||
      current === undefined ||
      current.mailboxId !== from.mailboxId ||
      current.folder !== from.name
    )
      return;
    const to = into(current).find(
      (offer) => offer.folder.id === folder.id && offer.folder.name === folder.name,
    );
    if (to !== undefined && !to.disabled)
      void moveIntoFolder(press, read, report, current, to.folder, words, (changed) =>
        engine.subscribe(changed),
      );
  });
  return useMemo(() => ({ into, send }), [into, send]);
}

/** What the rail's Folders group draws for the frame's life, off the ground alone: the folders, and the letters each
 * folder's unread count is read off. Null while the account does not use folders: then no group stands. */
export function useFolderRailLive(): {
  readonly folders: readonly FolderEntity[];
  readonly ready: boolean;
  readonly messages: readonly EngineMessage[];
} | null {
  const presented = usePresented(); // throws where no ground stands above
  const derived = useDerivedVersion();
  const folders = useFolders();
  const { foldersEnabled, known } = useConsent();
  const { bootstrapping } = useSyncStatus();
  const ready = known && !bootstrapping;
  const messages = useMemo(
    () => atStamp(derived, presented.list<EngineMessage>("message")),
    [presented, derived],
  );
  return useMemo(
    () => (foldersEnabled ? { folders, messages, ready } : null),
    [foldersEnabled, folders, messages, ready],
  );
}

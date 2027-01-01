/**
 * HISTORY, LIVE: what History's seat calls once (`packages/app/src/history/Seat.tsx`). Every letter the account owns,
 * newest first: the store's timeline (`useStoreTimeline`, the engine's one walker), the mirror painting first and
 * standing where the store does not answer. Nothing here has moved: each row names the folder the mail server keeps
 * it in. A letter inside a delete's Undo window is gone from the list while the window stands.
 *
 * The viewport drives paging. The timeline answers the count and the rail independently of loaded rows.
 */
import { useEffect, useMemo, useRef, type RefObject } from "react";
import { placedThreadMembers, threadMarkOf } from "@ohmail/client-engine";
import type { EngineMessage, FolderEntity } from "@ohmail/wire";
import { atStamp, useDerivedVersion, useEngine } from "../engine/context.js";
import { useFiltering, useQuickLetters, useQuickState } from "../lists/quick-find.js";
import { useListWindow } from "../lists/list-window.js";
import type { PlaceLiveArgs } from "../lists/place-live.js";
import { listTime } from "../place-list/place-list.js";
import { usePlaceListFeed, usePlaceListKeys, type PlaceListLiveOwn } from "../place-list/live.js";
import { useStableCallback } from "../press/stable-callback.js";
import { useDayClock } from "../session/day-clock.js";
import { useStoreTimeline } from "../session/store-timeline.js";
import { usePresented } from "../reading/presented-mirror.js";
import { stampOver } from "../text/format.js";
import { monthsOf, useHistoryList, type HistoryModel } from "./model.js";
import { historyFolder } from "./place-of.js";

/** What only History's seat can read. */
export interface HistoryLiveOwn extends PlaceListLiveOwn {
  /** The zone the reader's clock runs in. */
  readonly zone: string;
  readonly scroller: RefObject<HTMLDivElement | null>;
  /** A folder as the person reads it: its place's word where it is a place's, else its last part. */
  readonly placeLabel: (folder: string) => string;
  /** The folder the lists show each letter in, by id; null where only History has it. */
  readonly shownIn?: ReadonlyMap<string, string | null> | null;
}

/* The two History sorts, newest first: each row's time is read once and kept as a number, so the
   comparisons never parse a date again. Ties go by id, as everywhere else; equal rows keep their given order. */
function newestFirstSorted(rows: Iterable<EngineMessage>): EngineMessage[] {
  const decorated = [...rows].map((message) => {
    const iso = message.sortAt ?? message.date;
    return { message, at: listTime(iso) };
  });
  decorated.sort(
    (a, b) => b.at - a.at || (a.message.id < b.message.id ? -1 : a.message.id > b.message.id ? 1 : 0),
  );
  return decorated.map((entry) => entry.message);
}

function useFilteredTimeline(
  archive: ReturnType<typeof useStoreTimeline>,
  mirrorRows: readonly EngineMessage[],
) {
  // A local search walks the device's letters, independent of the current page of the archive.
  const filtering = useFiltering("history");
  // Include archive rows already on screen even if they are older than the mirror.
  const page = useRef({ start: 0, end: 0, shifted: 0 });
  const available = useMemo(() => {
    if (!filtering || archive.state !== "ready") return mirrorRows;
    const rows = new Map(mirrorRows.map((m) => [m.id, m]));
    /* A changed size means a new row (or a mirror row that deduplicated away). Inside the loop, a
       different object at the same id means the row moved. When neither happens the mirror's own
       array already reads newest first — hand that back instead of sorting a copy of it again. */
    let changed = rows.size !== mirrorRows.length;
    // Arrivals move the archive's slots, above the saved window or inside it: read where it stood and where it stands now.
    const delta = archive.shifted - page.current.shifted;
    const start = Math.max(0, page.current.start + Math.min(0, delta));
    const end = Math.min(archive.length, page.current.end + Math.max(0, delta));
    for (let i = start; i < end; i++) {
      const row = archive.rowAt(i);
      if (row && row !== "gone") {
        changed ||= rows.get(row.id) !== row;
        rows.set(row.id, row);
      }
    }
    return changed ? newestFirstSorted(rows.values()) : mirrorRows;
  }, [filtering, archive, mirrorRows]);
  const local = useQuickLetters("history", available);
  // The same list window and rail walk either the archive or the local result.
  const tl = useMemo(
    () =>
      filtering
        ? {
            ...archive,
            length: local.length,
            total: local.length,
            shifted: 0,
            rowAt: (i: number) => local[i] ?? null,
            want: () => {},
            jump: () => {},
          }
        : archive,
    [archive, filtering, local],
  );
  return { tl, page, local, filtering };
}

/* What History holds past the drawn part: a tick goes when the letter is gone or the search no longer shows it, never
   when its row is only out of sight. Nothing is asked of the server. */
function useHistoryKeeps(filtering: boolean, local: readonly EngineMessage[]) {
  const engine = useEngine();
  const derived = useDerivedVersion();
  const matching = useMemo(() => (filtering ? new Set(local.map((m) => m.id)) : null), [filtering, local]);
  return useMemo(
    () =>
      atStamp(derived, (id: string) => !engine.messageIsGone(id) && (matching === null || matching.has(id))),
    [engine, derived, matching],
  );
}

/* Every folder by its mailbox and name, to tell a folder of the mailbox from a place of ohmail. */
function useFolderPaths(): ReadonlySet<string> {
  const engine = useEngine();
  const derived = useDerivedVersion();
  return useMemo(
    () =>
      new Set(
        atStamp(derived, engine.read().list<FolderEntity>("folder")).map((folder) =>
          JSON.stringify([folder.mailboxId, folder.name]),
        ),
      ),
    [engine, derived],
  );
}

/* Mark all read means the whole list, and the list draws a part of it: every letter the device holds counts, and the
   older ones of the server's list as far as they are drawn. A letter drawn under its conversation's latest counts too. */
function useUnreadIds(
  onDevice: readonly EngineMessage[],
  drawn: readonly EngineMessage[],
  held: ReadonlySet<string>,
): readonly string[] {
  return useMemo(() => {
    const ids = new Set<string>();
    for (const row of [...onDevice, ...drawn])
      if (row.unread && !row.local && !held.has(row.id)) ids.add(row.id);
    return [...ids];
  }, [onDevice, drawn, held]);
}

export function useHistoryLive(args: PlaceLiveArgs, own: HistoryLiveOwn): HistoryModel {
  const engine = useEngine();
  const derived = useDerivedVersion();
  const now = useDayClock(null, own.zone);
  /* The mirror's own rows, newest first: the timeline's first paint, and what stands where the store is silent.
     Memoized on the projection's stamp: a folder-only sync moves the derived version but not the letters, and the
     sorted rows then stand by reference. A reader without stampOf falls back to the derived version. */
  const reader = engine.read();
  const messageStamp = reader.stampOf?.("message") ?? derived;
  const mirrorRows = useMemo(
    () => atStamp(messageStamp, newestFirstSorted(reader.list<EngineMessage>("message"))),
    [reader, messageStamp],
  );
  const archive = useStoreTimeline(engine, derived, mirrorRows);
  const { tl, page, local, filtering } = useFilteredTimeline(archive, mirrorRows);
  const keeps = useHistoryKeeps(filtering, local);
  /* The history's own words: a changed search makes the list another list, and nothing of the last
     one is held into it. Archive arrivals (`inserted`) keep holding, as they always have. */
  const { words } = useQuickState("history");
  // Leave room for the list pane's bottom padding in the physical scrollbar.
  const window = useListWindow({
    scrollerRef: own.scroller,
    count: tl.length,
    inserted: tl.shifted,
    maxScrollHeight: 8_000_000 - 16,
    listKey: words,
  });
  if (!filtering) page.current = { start: window.start, end: window.end, shifted: archive.shifted };
  const { want } = tl;
  useEffect(() => {
    want(window.visibleStart, window.visibleEnd);
  }, [want, window.visibleStart, window.visibleEnd]);
  const { held } = args.press.deleting;
  const presented = usePresented();
  const conversations = useMemo(() => {
    const folded = new Map<string, string>();
    const marks = new Map<string, ReturnType<typeof threadMarkOf>[]>();
    const raw = engine.read();
    const fromPresented = atStamp(derived, placedThreadMembers(presented));
    const fromRaw = placedThreadMembers(raw);
    const matching = filtering ? new Set(local.map((m) => m.id)) : null;
    const collect = (groups: typeof fromPresented, present: boolean): void => {
      for (const messages of groups.values()) {
        const members = messages.filter(
          (message) =>
            !message.local &&
            (!matching || matching.has(message.id)) &&
            !held.has(message.id) &&
            (present || presented.get<EngineMessage>("message", message.id) === undefined),
        );
        const latest = members.at(-1);
        if (!latest || members.length < 2) continue;
        for (const member of members.slice(0, -1)) folded.set(member.id, latest.id);
        marks.set(latest.id, members.map(threadMarkOf));
      }
    };
    collect(fromPresented, true);
    collect(fromRaw, false);
    return { folded, marks };
  }, [engine, presented, derived, held, local, filtering]);
  const slots = useMemo(() => {
    const out: (EngineMessage | "gone" | "folded" | null)[] = [];
    for (let i = window.start; i < window.end; i++) {
      const row = tl.rowAt(i);
      if (row === null || row === "gone") out.push(row);
      else if (held.has(row.id)) out.push("gone");
      else out.push(conversations.folded.has(row.id) ? "folded" : row);
    }
    return out;
  }, [tl, held, conversations, window.start, window.end]);
  const messages = useMemo(
    () =>
      filtering
        ? local.filter((row) => !held.has(row.id) && !conversations.folded.has(row.id))
        : slots.filter((row): row is EngineMessage => row !== null && row !== "gone" && row !== "folded"),
    [slots, filtering, local, held, conversations],
  );
  const unreadIds = useUnreadIds(filtering ? local : mirrorRows, messages, held);
  const feed = usePlaceListFeed(args, own, messages);
  /* Where the store does not answer, the mirror's facts say whether the list may be called empty; else the store's. */
  const mirrorOnly = filtering || tl.state === "unavailable";
  const { placeLabel, shownIn } = own;
  const folderPaths = useFolderPaths();
  const archiveMonths = !filtering && tl.state === "ready" ? tl.segments : null;
  const months = useMemo(() => archiveMonths ?? monthsOf(local, own.zone), [archiveMonths, local, own.zone]);
  const model = useHistoryList({
    ...feed.list,
    arrival: filtering ? "rest" : "first",
    keeps,
    walk: { ...feed.list.walk, replacePreview: (id) => args.commands.open(id, "replace") },
    messages,
    conversationMarks: conversations.marks,
    unreadIds,
    openMessage:
      args.route.open && conversations.folded.has(args.route.open)
        ? engine.read().get<EngineMessage>("message", args.route.open)
        : undefined,
    openRowId: args.route.open ? conversations.folded.get(args.route.open) : undefined,
    windowed: { scroller: own.scroller, window, total: tl.length, slots, jump: tl.jump },
    timelineCount: tl.state === "ready" || mirrorOnly ? (tl.total ?? tl.length) : undefined,
    timelineMonths: months,
    settled: mirrorOnly ? feed.settled : tl.state === "ready",
    owed: mirrorOnly ? feed.owed : false,
    placeOf: useStableCallback((m: EngineMessage) => {
      const folder = historyFolder(m, shownIn);
      return folderPaths.has(JSON.stringify([m.mailboxId, folder])) ? folder : placeLabel(folder);
    }),
    stamp: useMemo(() => stampOver(now), [now]),
    store: useMemo(() => ({ down: tl.state === "unanswered", retry: tl.retry }), [tl.state, tl.retry]),
  });
  usePlaceListKeys(model.list, own);
  return model;
}

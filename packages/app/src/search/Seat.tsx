/**
 * SEARCH'S SEAT: what stands above Search's two columns, and the value of its registration's `Above`. It hands the
 * frame's side and what only a file of this package can read to Search's live hook (`useSearchLive`, called here
 * once), and stands the model, the words beside the list and the reading column's blank (`SearchAbove`). Mounted
 * with Search's columns and unmounted with them. In the shape of the Ohbox's seat.
 *
 * It reads the ground through the live hook's readers and never mounts a piece of it. The field and the scroller are
 * the screen's own: the seat makes their refs and the screen stands them (`model.boxRef`, `model.scrollerRef`).
 */
import { useQuickSearchFrom } from "../place-list/QuickFind.js";
import type { EngineMessage } from "@ohmail/wire";
import { useSwitchEnded } from "@ohmail/app-logic/session/ui-vitals";
import { useBrowserOnline } from "@ohmail/app-logic/session/browser-online";
import { useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  useSearchLive,
  type SearchBy,
  type SearchFacetGroup,
  type SearchLiveOwn,
} from "@ohmail/app-logic/search";
import { useActionIds } from "@ohmail/app-logic/action";
import { useStableCallback } from "@ohmail/app-logic/press/stable-callback";
import { displayNameKey } from "@ohmail/app-logic/text";
import { displayTime, letterFolder, PLACE_LABEL, placeLabel } from "@ohmail/app-logic/text/format";
import { displayAddress } from "@ohmail/app-logic/text/idn";
import { useFrame, useSearchPosition, useSearchQuery } from "../frame/commands.js";
import { SearchIndexProgress } from "../frame/sync-activity.js";
import { fragmentOf } from "../frame/route.js";
import { ListMoveContext, type ListMove } from "@ohmail/app-logic/reading";
import { usePlaceVerbs } from "@ohmail/app-logic/place-list";
import { usePlaceListOwn } from "../place-list/own.js";
import { useRoomHolds } from "../frame/room.js";
import { usePlaceLiveArgs } from "../frame/place-live.js";
import { NONE } from "../host/index.js";
import { useTagsPreference } from "../tags/preference.js";
import { useText, useTimeZone, type Text } from "../text/index.js";
import { useCalendarMatches } from "../calendar/mail-search.js";
import type { SearchBeside } from "./beside.js";
import { blankOf } from "./blank.js";
import { SearchAbove } from "./SearchAbove.js";

/** A remote native host may discover its server's capability when Search opens, and again when service returns. */
function useSearchBy(by: SearchBy | (() => Promise<SearchBy>)): SearchBy {
  const read = typeof by === "function" ? by : undefined;
  const online = useBrowserOnline();
  const [answer, setAnswer] = useState<{ read: typeof read; value: SearchBy }>();
  const knownPeople = read !== undefined && answer?.read === read && answer?.value === "people";
  useEffect(() => {
    if (!read || !online || knownPeople) return;
    let current = true;
    void read().then(
      (value) => {
        if (current) setAnswer({ read, value });
      },
      () => {},
    );
    return () => {
      current = false;
    };
  }, [read, online, knownPeople]);
  if (typeof by === "string") return by;
  return answer && answer.read === read ? answer.value : "words";
}

/** What only this package can read, as the live hook takes it. */
function useOwn(): SearchLiveOwn {
  const { host, commands, previousProduct, route } = useFrame();
  const { enabled: tagsEnabled } = useTagsPreference();
  const straightBack = useQuickSearchFrom() !== null;
  const position = useSearchPosition();
  const sharedQuery = useSearchQuery();
  const localQuery = useRef("");
  const rememberedQuery = route.words.local ? localQuery : sharedQuery;
  /* Back from Calendar to the question it was opened from: the cursor stands on the result it stood on. */
  const [resumeId] = useState(() => {
    const at = position.current;
    const same = at?.address === fragmentOf(route) && at.query === rememberedQuery.current;
    return previousProduct === "cal" && same ? (at.hit ?? null) : null;
  });
  const holds = useRoomHolds();
  const t = useText("search");
  const shortcuts = useText("shortcuts");
  const boxRef = useRef<HTMLInputElement>(null);
  const scrollerRef = useRef<HTMLElement>(null);
  const localStore = useContext(SearchIndexProgress) !== null;
  const supply = host.capabilities.searchBy;
  const searchBy = useSearchBy(typeof supply === "object" ? supply.by : supply);
  const junkWire = host.wires.junk !== NONE;
  const readMailboxTotal = typeof supply === "object" ? supply.mailboxTotal : undefined;
  const zone = useTimeZone();
  return useMemo(
    (): SearchLiveOwn => ({
      t,
      shortcuts,
      rememberedQuery,
      holds,
      exit: commands.closeSearch,
      straightBack,
      boxRef,
      scrollerRef,
      zone,
      searchBy,
      localStore,
      junkWire,
      tagsEnabled,
      readMailboxTotal,
      resumeId,
    }),
    [
      t,
      shortcuts,
      rememberedQuery,
      holds,
      commands,
      zone,
      searchBy,
      junkWire,
      tagsEnabled,
      readMailboxTotal,
      resumeId,
      localStore,
      straightBack,
    ],
  );
}

/**
 * THE WORDS OF THE FOLDER PICKS, in one walk. A view key stands only where the inventory says the key IS the
 * system folder; a personal folder of its own that happens to share the name keeps its own words. Where two
 * picks' words read alike once keyed, each wears its own path instead — the way folderPicks tells twin leaves apart.
 * `t` is the rebuild key only: the words read the locale's own copy of the place names, so a new language has to
 * rebuild them; it stands unread here. A key the inventory never offered falls back as before.
 */
function folderWords(facets: readonly SearchFacetGroup[] | undefined, t: Text): (key: string) => string {
  void t;
  const words = new Map<string, string>();
  const paths = new Map<string, string>();
  const counts = new Map<string, number>();
  for (const item of facets?.find((group) => group.group === "folder")?.items ?? []) {
    if (item.pick.group !== "folder") continue;
    const { key, raw } = item.pick;
    const word = !Object.hasOwn(PLACE_LABEL, key)
      ? key
      : raw !== null
        ? placeLabel(raw)
        : (PLACE_LABEL[key] ?? key);
    counts.set(displayNameKey(word), (counts.get(displayNameKey(word)) ?? 0) + 1);
    if (raw !== null) paths.set(key, raw);
    words.set(key, word);
  }
  for (const [key, word] of words) {
    const own = paths.get(key);
    if (own !== undefined && (counts.get(displayNameKey(word)) ?? 0) > 1) words.set(key, own);
  }
  return (key: string) =>
    words.get(key) ?? (Object.hasOwn(PLACE_LABEL, key) ? (PLACE_LABEL[key] ?? key) : key);
}

export function SearchSeat({ children }: { readonly children: ReactNode }): ReactNode {
  const { plan, commands, route } = useFrame();
  useSwitchEnded(route, true);
  const t = useText("search");
  const args = usePlaceLiveArgs();
  const own = useOwn();
  const live = useSearchLive(args, own);
  const heldPlaces = own.holds.places;
  const { model, archiveHit, now, placeOf, junk, junkReadable, people, senders, marksOf } = live;
  // A lifted letter stands in Action, not in the place it came from.
  const inAction = useActionIds();
  const actionWord = useText("action")("title");
  const { length, slotAt } = model;
  const events = useCalendarMatches();
  const surface = useMemo(() => {
    const rows: EngineMessage[] = [];
    for (let i = 0; i < length; i++) {
      const slot = slotAt(i);
      if (slot.kind === "hit") rows.push(slot.hit.message);
    }
    return rows;
  }, [length, slotAt]);
  const { verbs: placeVerbs } = usePlaceVerbs(args, usePlaceListOwn(), surface);
  /* A ROW STANDS FOR ITS CONVERSATION, as an Ohbox row does: a set of rows moved is a set of conversations moved (the
     Ohbox's picks pass every picked conversation the same way). */
  const verbs = useMemo(
    () => ({
      ...placeVerbs,
      bulkVerbs: {
        ...placeVerbs.bulkVerbs,
        run: (...[action, ids, options]: Parameters<typeof placeVerbs.bulkVerbs.run>) =>
          placeVerbs.bulkVerbs.run(
            action,
            ids,
            action.startsWith("move:") ? { ...options, conversationIds: new Set(ids) } : options,
          ),
      },
    }),
    [placeVerbs],
  );
  const { onMessageAction } = verbs;
  const move: ListMove = useStableCallback<ListMove>((message, destination) =>
    onMessageAction(`move:${destination}`, message, "letter"),
  );
  const placeOfFolder = useMemo(() => folderWords(model.facets, t), [model.facets, t]);
  const beside: SearchBeside = useMemo(
    () => ({
      selection: { rows: surface, verbs },
      words: {
        name: (m) => m.from.name || null,
        address: (m) => displayAddress(m.from.address),
        stamp: (m) => displayTime(m, now),
        /* THE PLACE, NOT THE FOLDER: a letter consent keeps in History is said to be there. */
        place: (m) => {
          const filed = heldPlaces.get(m.id);
          if (filed !== undefined) return placeLabel(filed);
          if (inAction.has(m.id)) return actionWord;
          const lies = letterFolder(m, placeOf);
          if (lies === null) return t("hitHistory");
          // Search filters by the stored Screener folder even when the letter presents in Ohbox.
          return placeLabel(lies === "INBOX" && m.folder === "ohmail/Screener" ? m.folder : lies);
        },
        placeOfFolder,
      },
      junk: junk ?? NONE,
      junkReadable,
      keysShown: plan.pointer !== "coarse",
      people,
      senders,
      events,
      go: { address: (address) => commands.go({ place: "address", sub: address }) },
      marks: marksOf,
    }),
    [
      placeOfFolder,
      now,
      placeOf,
      heldPlaces,
      inAction,
      actionWord,
      t,
      junk,
      junkReadable,
      plan.pointer,
      people,
      senders,
      events,
      commands,
      surface,
      verbs,
      marksOf,
    ],
  );
  return (
    <SearchAbove model={model} archiveHit={archiveHit} beside={beside} blank={blankOf(model, t)}>
      <ListMoveContext.Provider value={move}>{children}</ListMoveContext.Provider>
    </SearchAbove>
  );
}

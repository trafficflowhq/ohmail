/**
 * SEARCH, LIVE: what Search's seat calls once (`packages/app/src/search/Seat.tsx`). It assembles the list's input
 * (`SearchListInput`) from the frame's side (`args`), the mail ground's readers and the engine, calls the list's
 * behaviour (`useSearchList`) once, and hands the seat what is said beside the list. In the shape of the Ohbox's
 * `live.ts`.
 *
 * WHERE EACH INPUT COMES FROM. The frame (`args`): the scope the order is kept under, the commands a result is
 * opened with. The ground, each reader throwing where none stands: the presented mirror and the partition (where a
 * letter is presented, the account's own addresses), the consent row (folders), the mail state (the mailboxes whose
 * Junk folder no pass reaches). The engine: the list's passes.
 * What only a file of `packages/app` can read (`own`): the words, the field and the scroller, what the
 * host's server takes, the Screener's rows, which places the host hands.
 *
 * A result opens in Search through the frame, which keeps the list mounted.
 * The question asked starts the search mark (`beginSearch`), which the device's first paint ends.
 */
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import {
  addressBook,
  searchConversationKeyOf,
  searchSenderBook,
  threadMarksIndex,
  type OhmailEngine,
  type AddressBookEntry,
  type EntityReader,
  type SearchHit,
  type ThreadMark,
} from "@ohmail/client-engine";
import type { EngineMessage, FolderEntity, SearchSender, TagDTO } from "@ohmail/wire";
import { useConsent } from "../consent/consent-row.js";
import { usePartition } from "../consent/partition.js";
import { atStamp, useDemoMode, useDerivedVersion, useEngine } from "../engine/context.js";
import { useZoneNav } from "../keys/zone-nav.js";
import { junkFolderFacts } from "../lists/folders.js";
import type { PlaceLiveArgs } from "../lists/place-live.js";
import { useMailState } from "../mail-state/mail-state-binding.js";
import { useStableCallback } from "../press/stable-callback.js";
import { usePresented } from "../reading/presented-mirror.js";
import { useDayClock } from "../session/day-clock.js";
import { beginSearch } from "../session/ui-vitals.js";
import type { Translator } from "../text/translator.js";
import { matchesFacet } from "./facets.js";
import { filtersFromLink, heldByLink, narrowingFromLink } from "./link.js";
import { narrowingMatch } from "./narrowing.js";
import { useSearchOpen } from "./live-open.js";
import { useSearchCollation } from "./place-inventory.js";
import { useSearchList } from "./search-list.js";
import type { SearchListInput, SearchListModel } from "./types.js";

/** This closure holds only the address-book inputs and the book it builds lazily. */
function peopleFrom(
  presented: EntityReader,
  ownAddresses: readonly string[],
): () => readonly AddressBookEntry[] {
  let book: readonly AddressBookEntry[] | undefined;
  return () => (book ??= addressBook(presented, { exclude: ownAddresses, includeRobots: true }));
}

function usePeople(
  presented: EntityReader,
  ownAddresses: readonly string[],
): () => readonly AddressBookEntry[] {
  const version = useDerivedVersion();
  return useMemo(
    () => atStamp(version, peopleFrom(presented, ownAddresses)),
    [presented, version, ownAddresses],
  );
}

function useSenderDirectory(engine: OhmailEngine) {
  const reader = engine.read();
  const stamp = reader.stampOf("message");
  const local = useMemo(() => {
    let rows: SearchSender[] | undefined;
    return atStamp(stamp, () => (rows ??= searchSenderBook(reader)));
  }, [reader, stamp]);
  const archive = useStableCallback(() => engine.searchSenders());
  return useMemo(() => ({ local, archive }), [local, archive]);
}

/** Exported for direct testing. */
export function useSearchTags(engine: OhmailEngine, enabled: boolean | undefined) {
  const reader = engine.read();
  const tagStamp = reader.stampOf("tag");
  const compare = useSearchCollation();
  return useMemo(
    () =>
      enabled
        ? atStamp(
            tagStamp,
            [...reader.list<TagDTO>("tag")].sort((a, b) => compare(a.name, b.name)),
          )
        : undefined,
    [enabled, reader, tagStamp, compare],
  );
}

/** What only Search's seat can read: the words, the field and the scroller, the host's answers. */
export interface SearchLiveOwn {
  readonly holds: NonNullable<SearchListInput["holds"]>;
  readonly rememberedQuery: { current: string };
  readonly exit: () => void;
  /** Opened from a list's own field: Escape goes straight back there. */
  readonly straightBack?: boolean;
  /** Search's own words (`search`), which its keys are listed under too. */
  readonly t: Translator;
  /** The names the key sheet lists the keyboard's zones under. */
  readonly shortcuts: Translator;
  readonly boxRef: RefObject<HTMLInputElement | null>;
  readonly scrollerRef: RefObject<HTMLElement | null>;
  /** The zone the reader's clock runs in. */
  readonly zone: string;
  /** What the host's server takes (`HostCapabilities.searchBy`). */
  readonly searchBy: "people" | "words";
  /** The host hands a Junk window: the empty answer may point to it. */
  readonly junkWire: boolean;
  readonly tagsEnabled?: boolean;
  readonly localStore?: boolean;
  readonly readMailboxTotal?: SearchListInput["readMailboxTotal"];
  readonly resumeId?: SearchListInput["resumeId"];
}

/** What the seat stands beside the list: the model and the facts its words are said from. */
export interface SearchLive {
  readonly senders: ReturnType<typeof useSenderDirectory>;
  readonly model: SearchListModel;
  readonly archiveHit: SearchHit["message"] | null;
  /** The day the stamps beside the list are said from. */
  readonly now: Date;
  /** Where each letter is presented (`null`: History); absent where no partition stands (the demo). */
  readonly placeOf: ReadonlyMap<string, string | null> | null;
  /** What the empty answer says of the provider's Junk folder, which no pass reaches; null says nothing. */
  readonly junk: ReturnType<typeof junkFolderFacts>;
  readonly junkReadable: boolean;
  /** The address book for a person-first question, built when asked, once per mirror version. */
  readonly people: () => readonly AddressBookEntry[];
  /** A row's conversation as its squares, from this device's copy of the thread; none for a letter alone. */
  readonly marksOf: (m: EngineMessage) => readonly ThreadMark[] | undefined;
}

/** The squares of a row's conversation, as History and the Ohbox draw them: two letters or more on this device. */
export function useConversationMarks(
  presented: EntityReader,
): (m: EngineMessage) => readonly ThreadMark[] | undefined {
  const version = useDerivedVersion();
  const marks = useMemo(() => {
    let index: ReturnType<typeof threadMarksIndex> | undefined;
    return atStamp(version, () => (index ??= threadMarksIndex(presented)));
  }, [presented, version]);
  return useStableCallback((m: EngineMessage) => {
    // A letter that stands alone (held at the gate) draws no conversation's squares: they follow its key.
    const of =
      m.threadId === null || searchConversationKeyOf(m) !== m.threadId ? undefined : marks().get(m.threadId);
    return of && of.length >= 2 ? of : undefined;
  });
}

/** What the field shows: the typed words over the address they were typed on and over the ones we wrote ourselves;
 * the words of any other address. */
function fieldQuery(
  routeWords: PlaceLiveArgs["route"]["words"],
  typingFrom: PlaceLiveArgs["route"]["words"] | null,
  written: readonly PlaceLiveArgs["route"]["words"][],
  linkedQuery: string | undefined,
  typed: string,
): string {
  if (typingFrom === routeWords || written.some((words) => heldByLink(words, routeWords))) return typed;
  return linkedQuery ?? typed;
}

/** The field and the page's address: the field follows the keys, the address follows once they rest, and an address
 * from elsewhere (a link, Back) wins over both. */
function useSearchAddress(args: PlaceLiveArgs, rememberedQuery: SearchLiveOwn["rememberedQuery"]) {
  const openId = args.route.open;
  // A route made anew with the same words is the same address.
  const [address, setAddress] = useState(args.route.words);
  const moved = address !== args.route.words && !heldByLink(address, args.route.words);
  if (moved) setAddress(args.route.words);
  const routeWords = moved ? args.route.words : address;
  const linkedQuery = routeWords.q ?? (Object.keys(routeWords).length > 0 ? "" : undefined);
  const [typed, setQuery] = useState(() => linkedQuery ?? rememberedQuery.current);
  // The field follows keystrokes while the browser unwinds the preview entry, and while the address catches up.
  const typingFrom = useRef<PlaceLiveArgs["route"]["words"] | null>(null);
  // Our own address writes the route has yet to bring back, oldest first.
  const written = useRef<PlaceLiveArgs["route"]["words"][]>([]);
  // Whether the field took a key the address does not hold: only then does a pause write it.
  const unwritten = useRef(false);
  const query = fieldQuery(routeWords, typingFrom.current, written.current, linkedQuery, typed);
  useEffect(() => {
    const answered = written.current.findIndex((words) => heldByLink(words, routeWords));
    if (answered >= 0) {
      // It answers that write and those before it; the field keeps what it took since.
      written.current.splice(0, answered + 1);
      typingFrom.current = routeWords;
      return;
    }
    if (typingFrom.current === routeWords) return;
    // An address from elsewhere: nothing typed before it is owed to it.
    written.current = [];
    unwritten.current = false;
    if (linkedQuery === undefined) return;
    rememberedQuery.current = linkedQuery;
    setQuery(linkedQuery);
  }, [routeWords, linkedQuery, rememberedQuery]);
  const wrote = useStableCallback((words: PlaceLiveArgs["route"]["words"]) => {
    if (!heldByLink(words, routeWords)) written.current.push(words);
  });
  const replaceWords = useStableCallback((words: PlaceLiveArgs["route"]["words"], open = openId) => {
    wrote(words);
    args.commands.go(
      { ...args.route, words, open },
      { replace: true, history: open !== null ? "preview" : openId !== null ? "dismiss-preview" : undefined },
    );
  });
  const onQuery = useStableCallback((q: string) => {
    beginSearch();
    rememberedQuery.current = q;
    // The field follows this key at once; the address takes the words once the typing pauses (link.ts settles).
    typingFrom.current = routeWords;
    unwritten.current = true;
    setQuery(q);
  });
  const dismissPreview = useStableCallback(() => {
    typingFrom.current = routeWords;
    replaceWords(routeWords, null);
  });
  const refine = useStableCallback((words: PlaceLiveArgs["route"]["words"], open: string | null) => {
    unwritten.current = false;
    replaceWords(words, open);
  });
  const typedSince = useStableCallback(() => unwritten.current);
  return { query, onQuery, routeWords, refine, typedSince, dismissPreview, wrote };
}

export function useSearchLive(args: PlaceLiveArgs, own: SearchLiveOwn): SearchLive {
  const engine = useEngine();
  const demo = useDemoMode();
  const presented = usePresented(); // throws where no ground stands above
  const { consentView, ownAddresses } = usePartition(); // throws where no ground stands above
  const { foldersEnabled } = useConsent(); // throws where no ground stands above
  const { mailboxes } = useMailState();
  const now = useDayClock(null, own.zone);
  const tags = useSearchTags(engine, own.tagsEnabled);
  const openId = args.route.open;
  const { query, onQuery, routeWords, refine, typedSince, dismissPreview, wrote } = useSearchAddress(
    args,
    own.rememberedQuery,
  );
  const placeOf = consentView?.placeOf ?? null;
  const [carried, carry] = useState<SearchHit["message"] | null>(null);
  useEffect(() => {
    carry((hit) => (hit?.id === openId ? hit : null));
  }, [openId]);
  const onOpen = useSearchOpen(
    args,
    (id) => presented.get<EngineMessage>("message", id),
    (id) => engine.messageIsGone(id),
    carry,
    wrote,
  );
  const openResult = carried?.id === openId ? carried : null;
  /* The letter the reader shows: the mirror's current copy if one stands for this id, else the row as opened.
     One row serves the list and the refine check alike. */
  const openShown = openId === null ? null : (presented.get<EngineMessage>("message", openId) ?? openResult);
  const onRefine = useStableCallback((words: PlaceLiveArgs["route"]["words"]) => {
    const message = openShown;
    const matches =
      message !== null &&
      filtersFromLink(words, own.t).every(
        (facet) =>
          (facet.group === "tag" && !tags?.some(({ id }) => id === facet.raw)) ||
          matchesFacet(message, facet),
      ) &&
      narrowingMatch(narrowingFromLink(words), openId)(message);
    refine(words, matches ? openId : null);
  });
  const people = usePeople(presented, ownAddresses);
  const senders = useSenderDirectory(engine);
  const marksOf = useConversationMarks(presented);
  const model = useSearchList({
    engine,
    scope: args.scope,
    query,
    onQuery,
    onOpen,
    onRefine,
    typedSince,
    tags,
    linkWords: routeWords,
    openId,
    resumeId: own.resumeId,
    openResult: openShown,
    holds: own.holds,
    walkPreview: args.plan.columns === 2,
    closePreview: () => args.commands.open(null, "replace"),
    dismissPreview,
    onExit: own.exit,
    straightBack: own.straightBack === true,
    boxRef: own.boxRef,
    scrollerRef: own.scrollerRef,
    t: own.t,
    searchBy: own.searchBy,
    localStore: own.localStore,
    readMailboxTotal: own.readMailboxTotal,
    people,
  });
  /* Search's keys are inert where the rail holds the keyboard. */
  useZoneNav(own.shortcuts, {
    listFocusSelector: ".sr-hit[aria-current] :is(.oh-row-open, .oh-row[tabindex])",
    reader: {
      selector: ".fr-reading [data-reading-scroll]",
      focusSelector: ".fr-reading",
      disabled: openId === null,
    },
  });
  const junkReadable = !demo && foldersEnabled && own.junkWire;
  const version = useDerivedVersion();
  const junk = useMemo(
    () =>
      junkFolderFacts(
        mailboxes ?? [],
        junkReadable ? atStamp(version, engine.read().list<FolderEntity>("folder")) : [],
      ),
    [engine, junkReadable, mailboxes, version],
  );
  return {
    model,
    archiveHit: openResult,
    now,
    placeOf,
    junk,
    senders,
    junkReadable,
    people,
    marksOf,
  };
}

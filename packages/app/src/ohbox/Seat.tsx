/**
 * THE OHBOX'S SEAT: what stands above the Ohbox's two columns, and the value of its registration's `Above`. It hands
 * the frame's side and what only a file of this package can read to the Ohbox's live hook (`useOhboxLive`, called
 * here once), and stands the model and the words beside the list (`OhboxAbove`). Mounted with the Ohbox's columns
 * and unmounted with them. THE MODEL OF A PLACE'S SEAT: another place's `Seat.tsx` has this shape.
 *
 * It reads the ground through the live hook's readers and never mounts a piece of it. NOT HERE, each absent until
 * the part that draws it stands: Pull new mail (the ground's feeder hands it, with the rail's foot), the rows as
 * shape before the first mail, the cards over the list's head and the sender's sheet. A row dragged
 * to a rail place is the frame's gesture over the list's own verbs (`useRailDrag`).
 */
import type { EngineMessage } from "@ohmail/wire";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { useOhboxLive, type ListAnswer, type OhboxLiveOwn, type RowAsk } from "@ohmail/app-logic/ohbox";
import { isTypingTarget } from "@ohmail/app-logic/keys";
import { wordsOver } from "@ohmail/app-logic/reader";
import { useStableCallback } from "@ohmail/app-logic/press/stable-callback";
import { useScreenerAcknowledgements } from "@ohmail/app-logic/consent";
import { useSwitchEnded } from "@ohmail/app-logic/session/ui-vitals";
import { usePull } from "@ohmail/app-logic/session/pull-new-mail";
import { answerThrough, type ComposerAnswers } from "@ohmail/app-logic/writing/answer";
import { useComposer } from "@ohmail/app-logic/writing/composer-record";
import { useWriting } from "../write/above.js";
import { avatarHue, rowAddress, rowStamp, senderName, tagsOfMessage } from "@ohmail/app-logic/text/format";
import { displayAddress } from "@ohmail/app-logic/text/idn";
import { fragmentOf, routeOf } from "../frame/route.js";
import { keepOhboxForCalendar, takeOhboxAfterCalendar } from "../frame/route-memory.js";
import { useFrame, useOhboxPosition, useResumingReader } from "../frame/commands.js";
import { isCalendarPlace } from "../frame/product.js";
import { usePlaceLiveArgs } from "../frame/place-live.js";
import { useRailDrag } from "../frame/rail-drag.js";
import { useFolderDrop } from "../folder/move-into.js";
import { useOwnAddresses } from "../frame/room.js";
import { NONE } from "../host/index.js";
import { hasReplyAll } from "../reader/actions/use-verbs.js";
import { scrollerOf } from "../reader/read-dom.js";
import { useLetterTagOffers } from "../reader/use-letter-tag-offers.js";
import { useScreener } from "../screener/contract.js";
import { useTagsPreference } from "../tags/preference.js";
import { tagHue } from "../tags/colours.js";
import { useText, useTimeZone } from "../text/index.js";
import { type OhboxBeside } from "./beside.js";
import { rowOf, SEATED, useListKeepsKeyboard, useRowFocusFollow, type Page } from "./keyboard.js";
import { OhboxAbove } from "./OhboxAbove.js";
import { OhboxRowAsk } from "./OhboxRowAsk.js";
import { OhboxTagPicker, type TagAsk } from "./OhboxTagPicker.js";
import { useOhboxReminderOffer } from "./selection-verbs.js";
import { useCursorStaging, useStagedKeys } from "./staging.js";

/**
 * THE PAGE THE OHBOX IS DRAWN IN, read through the list's own scroller once the list stands: the seat draws no
 * element of its own, and shared code touches no global.
 */
function usePage(): { readonly read: Page; readonly from: (list: RefObject<HTMLElement | null>) => void } {
  const list = useRef<RefObject<HTMLElement | null> | null>(null);
  return useMemo(
    () => ({
      read: () => list.current?.current?.ownerDocument ?? null,
      from: (ref) => {
        list.current = ref;
      },
    }),
    [],
  );
}

/**
 * A ROW ENTERED WHERE ONE COLUMN STANDS hands the keyboard to the letter over the list once the letter stands, as a
 * sheet took it. A walk by `j` enters nothing and keeps the keyboard; the list's rule gives it back when the letter
 * closes.
 */
function useKeyboardToEnteredLetter(
  open: string | null,
  page: Page,
  oneColumn: boolean,
): (id: string) => void {
  const entered = useRef<string | null>(null);
  /* A LETTER THE WINDOW'S NARROWING STANDS OVER THE LIST takes the keyboard too, as today's sheet took it when the
     crossing raised it: else Escape closes it with the keyboard nowhere, and the list's rule has nothing to give back. */
  const wasOneColumn = useRef(oneColumn);
  if (oneColumn && !wasOneColumn.current && open !== null) entered.current = open;
  wasOneColumn.current = oneColumn;
  useEffect(() => {
    const id = entered.current;
    if (id === null || open !== id) return;
    const doc = page();
    const section = doc?.querySelector("section.fr-reading") ?? null;
    /* A reply being written keeps the keyboard: the window folded around it, and nothing was entered. */
    const held = doc?.activeElement ?? null;
    if (isTypingTarget(held) && section !== null && section.contains(held)) {
      entered.current = null;
      return;
    }
    const column = scrollerOf(section);
    if (column === null) return;
    entered.current = null;
    column.focus({ preventScroll: true });
  });
  return useStableCallback((id: string) => {
    entered.current = id;
  });
}

/** What only this package can read, as the live hook takes it. */
function useOwn(
  page: Page,
  askRow: OhboxLiveOwn["askRow"],
  pickTags: OhboxLiveOwn["pickTags"],
): OhboxLiveOwn {
  const { host, route, commands, plan } = useFrame();
  const t = useText("ohbox");
  const screening = useText("screening");
  const session = useText("session");
  const tag = useText("tag");
  const markAll = useText("markAll");
  const words = useMemo(
    () => wordsOver({ ohbox: t, screening, session, tag, markAll }),
    [t, screening, session, tag, markAll],
  );
  const ownAddresses = useOwnAddresses();
  /* The Screener's one model, as the ground stands it: who waits at the door, without a sender on their way out. */
  const screener = useScreener();
  const waiting = screener.waiting.filter((w) => !screener.isExiting(w.id));
  const firstRun = host.wires.firstRun;
  /* The reading column's scroller, read at the moment it is asked: the reader's sheet mounts and goes under it. */
  const readColRef = useMemo<RefObject<HTMLDivElement | null>>(
    () => ({
      get current() {
        return page()?.querySelector<HTMLDivElement>(SEATED.reading) ?? null;
      },
    }),
    [page],
  );
  const anchors = useMemo(
    () => ({
      pickTag: () => page()?.querySelector<HTMLElement>(`${SEATED.list} .pl-selection-foot`) ?? null,
      row: (id: string) => {
        const doc = page();
        return doc === null ? null : rowOf(doc, id);
      },
    }),
    [page],
  );
  /* An answer from a row is the one composer's (Reply toggles its editor on the letter, Forward asks first, Draft
     reply asks the drafter), as the reader's are. */
  const composer = useComposer();
  const { replyTo } = useWriting();
  const answer = useStableCallback((how: ListAnswer, m: EngineMessage) =>
    answerThrough({ ...answersOf(composer), replyTo }, how, m),
  );
  return {
    t,
    words,
    shortcuts: useText("shortcuts"),
    cursor: useText("cursor"),
    zone: useTimeZone(),
    rowSelector: "[data-id]",
    anchors,
    readColRef,
    at: { reading: SEATED.reading, openRow: `${SEATED.list} .oh-row[data-open] .oh-row-open` },
    doorbell: {
      initials: waiting.map((w) => w.initial),
      hues: waiting.map((w) => avatarHue(w.from.address)),
      count: screener.waitingCount,
      settled: screener.queueSettled,
      storeSettled: screener.storeSettled,
    },
    setupHref: firstRun === NONE ? undefined : firstRun.setupHref,
    answer,
    replyAll: (m) => hasReplyAll(m, ownAddresses, host.engine.read()),
    pickTags,
    onRowEntered: useKeyboardToEnteredLetter(route.open, page, plan.columns === 1),
    askRow,
    cursorStaging: useCursorStaging(page),
    restoring: useResumingReader()?.filterScope !== undefined,
  };
}

function useLocatedLetter(arrival: string | null, open: string | null): string | null {
  const [located, setLocated] = useState<string | null>(null);
  // Keep the wash on the arriving letter after the Ohbox takes the entry, until another letter is shown.
  useLayoutEffect(() => {
    setLocated((current) => arrival ?? (current === open ? current : null));
  }, [arrival, open]);
  return located;
}

function useOhboxScroll({
  listScrollerRef: scroller,
  listInput: { settled, count },
}: ReturnType<typeof useOhboxLive>["model"]): void {
  const { host, route } = useFrame();
  const address = host.device.address;
  const memory = useOhboxPosition();
  const scope = host.session.scope;
  const here = useRef(fragmentOf(route));
  const pendingTop = useRef<number | null>(null);
  here.current = fragmentOf(route);
  useLayoutEffect(() => {
    const list = scroller.current;
    if (!list || (address.listPosition && list.clientHeight > 0)) return;
    const saved = memory.current;
    memory.current = null;
    const calendarTop = scope === null ? null : takeOhboxAfterCalendar(here.current, scope);
    pendingTop.current = saved?.address === here.current ? saved.top : calendarTop;
    return () => {
      const next = routeOf(address.read()).place;
      const calendar = isCalendarPlace(next);
      if (!calendar && next !== "search" && next !== "screener") return;
      const position = { address: here.current, top: list.scrollTop };
      memory.current = position;
      if (calendar && scope !== null) keepOhboxForCalendar(position.address, scope, position.top);
    };
  }, [address, scope, memory, scroller]);
  useLayoutEffect(() => {
    const list = scroller.current;
    if (!list || pendingTop.current === null) return;
    list.scrollTop = pendingTop.current;
    if (settled || Math.abs(list.scrollTop - pendingTop.current) < 1) pendingTop.current = null;
  }, [count, scroller, settled]);
}

function useOhboxListFocus(
  model: ReturnType<typeof useOhboxLive>["model"],
  page: ReturnType<typeof usePage>,
) {
  const scroller = model.listScrollerRef;
  useOhboxScroll(model);
  useLayoutEffect(() => page.from(scroller), [page, scroller]);
  useRowFocusFollow(model.selected?.id ?? null, page.read);
  useStagedKeys(model.staged, page.read);
  useListKeepsKeyboard(page.read);
  const onDrop = useFolderDrop(model.drag.onDrop, model.clearPicked);
  useRailDrag({ ...model.drag, onDrop, rows: `${SEATED.list} .oh-row[data-id]`, page: page.read });
}

export function OhboxSeat({ children }: { readonly children: ReactNode }): ReactNode {
  const { host, plan, commands, route } = useFrame();
  const { enabled: tagsEnabled } = useTagsPreference();
  const storageCard = host.features.storageCard;
  const page = usePage();
  const [rowAsk, setRowAsk] = useState<RowAsk | null>(null);
  const [tagAsk, setTagAsk] = useState<TagAsk | null>(null);
  const trashAcknowledged = useScreenerAcknowledgements().has("moveToTrash");
  const askRow = useStableCallback((ask: RowAsk | null) => {
    if (ask?.kind === "delete" && trashAcknowledged) ask.act("delete");
    else setRowAsk(ask);
  });
  const own = useOwn(page.read, askRow, (ids, anchor, point) => {
    if (tagsEnabled) setTagAsk({ ids, anchor, point });
  });
  const args = usePlaceLiveArgs();
  const square = useResumingReader()?.square ?? null;
  const landing = useWriting().composeLanding;
  const live = useOhboxLive(args, own, square, landing, tagsEnabled);
  const located = useLocatedLetter(args.entered.letter, route.open);
  const { model, replacing, now, absoluteTime, flipTime, tags, mail, notOrganizing, sentLabelOf } = live;
  if (replacing && rowAsk !== null) setRowAsk(null);
  if ((replacing || !tagsEnabled) && tagAsk !== null) setTagAsk(null);
  useOhboxReminderOffer(live);
  useLetterTagOffers(tags, model.selected, live.toggleTag, model.picked.size);
  useSwitchEnded(route, live.onScreen);
  useOhboxListFocus(model, page);
  const { doorbell, setupHref } = own;
  const resume = host.setup === NONE ? undefined : host.setup.resume;
  /* The ground's one Pull new mail: the list under a finger and the list's head ring the same flight as the foot. */
  const pull = usePull();
  /* The rows' words, held while what they say stands: a row is drawn again when its words move, never for a new
     object of the same words. */
  const words: OhboxBeside["words"] = useMemo(
    () => ({
      name: senderName,
      address: (m) => rowAddress(m),
      stamp: (m) => {
        const s = rowStamp(m, now, absoluteTime);
        return {
          when: s.time,
          expanded: absoluteTime,
          ...(s.timeTitle ? { title: s.timeTitle } : {}),
          ...(s.timeSpoken ? { spoken: s.timeSpoken } : {}),
        };
      },
      sentTo: (m) => sentLabelOf(m),
      mailbox: (a) => displayAddress(a),
      tag: (m) => {
        const first = tagsEnabled ? tagsOfMessage(m, tags)[0] : undefined;
        return first ? { name: first.name, hue: tagHue(first.hue) } : null;
      },
    }),
    [now, absoluteTime, sentLabelOf, tags, tagsEnabled],
  );
  const beside: OhboxBeside = useMemo(
    () => ({
      words,
      mail,
      doorbell: { count: doorbell.count, settled: doorbell.settled },
      notOrganizing,
      first: storageCard === NONE ? null : storageCard.render(),
      pull: pull === null ? NONE : { busy: pull.pulling, result: pull.result, run: pull.pull },
      keysShown: plan.pointer !== "coarse",
      askRow,
      canDelete: (id) => host.engine.verbRead()?.get<EngineMessage>("message", id) != null,
      flipTime,
      located,
      go: {
        screener: () => commands.go({ place: "screener" }),
        history: () => commands.go({ place: "history" }),
        mailboxes: () => commands.go({ place: "settings", sub: "mailboxes" }),
        ...(resume ? { connectMailbox: resume } : {}),
        ...(setupHref ? { mailboxesHref: setupHref } : {}),
        /* The first run again, for one mailbox nobody agreed to organize. */
        organize: (mailboxId) =>
          commands.go({
            place: "ohbox",
            stage: { id: "firstRun", words: { how: "again", mailbox: mailboxId } },
          }),
      },
    }),
    [
      words,
      mail,
      doorbell.count,
      doorbell.settled,
      notOrganizing,
      storageCard,
      host.engine,
      askRow,
      plan.pointer,
      flipTime,
      located,
      commands,
      setupHref,
      resume,
      pull,
    ],
  );
  return (
    <OhboxAbove model={model} beside={beside}>
      {children}
      <OhboxRowAsk ask={replacing ? null : rowAsk} row={own.anchors.row} onClose={() => setRowAsk(null)} />
      {!replacing && tagsEnabled && tagAsk ? (
        <OhboxTagPicker
          ask={tagAsk}
          tags={tags}
          toggle={live.bulkToggleTag}
          onClose={() => setTagAsk(null)}
        />
      ) : null}
    </OhboxAbove>
  );
}

/** The composer's answering doors alone: the seat hands no more of the record on. */
function answersOf(c: Omit<ComposerAnswers, "replyTo">): Omit<ComposerAnswers, "replyTo"> {
  return {
    toggleReply: c.toggleReply,
    openForward: c.openForward,
    openReply: c.openReply,
    replyAll: c.replyAll,
    draftReply: c.draftReply,
  };
}

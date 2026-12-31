/**
 * THE SCREENER'S LIST: its head with the three sections, the rows, what an empty section says, and Show more senders.
 * It reads the one model from `ScreenerAbove` and never makes one; its keys stand while it has them, and the
 * keyboard's zones are declared here: the arrows walk the senders as `j` and `k` do, and the list has no reading zone
 * (a sender is decided, not read). On one column the open sender stands over the list.
 */
import { QuickElsewhere, QuickFind, QuickNone } from "../place-list/QuickFind.js";
import { useQuickElsewhere } from "@ohmail/app-logic/lists/quick-elsewhere";
import { useSwitchEnded } from "@ohmail/app-logic/session/ui-vitals";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { quarantineShelf, shelfRowMatches } from "@ohmail/app-logic/press/quarantine-shelf";
import { Spinner } from "@ohmail/ui/base";
import { GroupHeading } from "@ohmail/ui/mail";
import { useOptionalKeyBindings } from "@ohmail/app-logic/keys";
import { useZoneNav } from "@ohmail/app-logic/keys/zone-nav";
import {
  emptyOf,
  screenerListSteps,
  useJunkView,
  useScreenerView,
  viewSender,
  type ScreenerState,
  type ScreenerView,
} from "@ohmail/app-logic/screener";
import { useEntered, useFrame, useSelectionBar } from "../frame/commands.js";
import type { PaneProps } from "../frame/contract.js";
import { NONE } from "../host/index.js";
import { ListColumn } from "../place-list/ListColumn.js";
import { segmentOf, useScreenerAbove, useScreenerBeside, type ScreenerSegment } from "./contract.js";
import { BulkDecision } from "./asks/BulkDecision.js";
import { Unsubscribe } from "./asks/Unsubscribe.js";
import { Empty } from "./list/Empty.js";
import { JunkFind, useScreenedSearch, type ScreenedSearch } from "./list/Find.js";
import { FoundNone, saidMatches } from "./list/FoundNone.js";
import { Head } from "./list/Head.js";
import { Junk } from "./list/Junk.js";
import { QuarantineMove } from "./list/QuarantineMove.js";
import { Notices } from "./list/Notices.js";
import { Rows } from "./list/Rows.js";
import { Tail } from "./list/Tail.js";
import { Tools } from "./list/Tools.js";
import { JunkLetter } from "./held/JunkLetter.js";
import type { ScreenerJunk, ScreenerJunkItem } from "./ports.js";
import { Failed } from "./sender/Failed.js";
import { Sender, type SenderWindow } from "./sender/Sender.js";
import { useText } from "../text/index.js";
import { useKeyWords } from "./words.js";
import "./screener.css";

import { SelectionActions, SelectionFoot } from "../place-list/SelectionFoot.js";
import { useRowContact } from "../place-list/use-row-contact.js";
import { usePickedSenders } from "./list/picked-senders.js";

const NO_SPAM: ScreenerState["spam"] = [];
const NO_JUNK: readonly ScreenerJunkItem[] = [];
const NO_BODY = (): void => undefined;

/** Where the list stands. Moving commits individual presses and leaves an Apply batch's Undo window open. */
export function useStanding(place: string, sub: string | null): void {
  const { standing } = useScreenerAbove();
  const where = `${place}/${segmentOf(sub)}`;
  useEffect(() => {
    standing(where);
  }, [standing, where]);
  useEffect(() => () => standing(null), [standing]);
}

function useSenderPreview(segment: ScreenerSegment, filtering: boolean) {
  const above = useScreenerAbove();
  const [preview, setPreview] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    if (!filtering) setPreview(undefined);
  }, [filtering, segment]);
  const select = useCallback(
    (id: string | null) => (filtering ? setPreview(id) : above.select(segment, id)),
    [above, segment, filtering],
  );
  return { selected: filtering && preview !== undefined ? preview : above.selected(segment), select };
}

/** The queue's first page is asked again when the Screener opens, once: the model makes the function anew on every draw. */
function useRereadOnOpen(rereadWaiting: () => void) {
  const reread = useRef(rereadWaiting);
  reread.current = rereadWaiting;
  useEffect(() => {
    reread.current();
  }, []);
}

function useScreenerList({ route, plan, keysHere }: PaneProps, { all, model, filtering }: ScreenedSearch) {
  const beside = useScreenerBeside();
  const above = useScreenerAbove();
  const { commands } = useFrame();
  const words = useKeyWords();
  const t = useText("screener");
  const phoneWindow = useRef<SenderWindow | null>(null);
  const listScroller = useRef<HTMLDivElement>(null);
  const [shelfPicked, setShelfPicked] = useState(false);
  const segment = segmentOf(route.sub);
  useStanding(route.place, route.sub);
  const go = useCallback(
    (to: ScreenerSegment) => commands.go({ place: "screener", sub: to === "waiting" ? null : to }),
    [commands],
  );
  const { selected, select } = useSenderPreview(segment, filtering);
  const selectJunk = useCallback((key: string | null) => above.select("junk", key), [above]);
  const oneColumn = plan.columns === 1;
  const senderOpen = route.words.sender === "open";
  const setSenderOpen = useCallback(
    (open: boolean) => {
      if (open === senderOpen) return;
      commands.go(
        { place: "screener", sub: route.sub, words: open ? { sender: "open" } : {} },
        open ? { history: "preview" } : { history: "dismiss-preview", replace: true },
      );
    },
    [commands, route.sub, senderOpen],
  );
  const { junk } = beside;
  const junkOn = segment === "spam" && junk !== NONE;
  const spam = useMemo(() => {
    if (!junkOn || !junk.held) return NO_SPAM;
    return quarantineShelf(model.spam, junk.held.ids).filter((row) =>
      shelfRowMatches(row, junk.search.query),
    );
  }, [junkOn, junk, model.spam]);
  const quarantine = junkOn && spam.length > 0 && (shelfPicked || junk.visible.length === 0);
  const state = useMemo(() => (junkOn ? { ...model, spam } : model), [model, spam, junkOn]);
  useEffect(() => {
    if (!junkOn || spam.length === 0) setShelfPicked(false);
  }, [junkOn, spam.length]);
  const view = useScreenerView({
    state,
    segment,
    filtering,
    selected,
    select,
    go,
    undo: beside.undo,
    words,
    oneColumn,
    reader: { open: senderOpen, setOpen: setSenderOpen },
  });
  const entered = useEntered();
  useEffect(() => {
    const id = entered.letter;
    if (id === null || junkOn) return;
    const row = view.rows
      .map(viewSender)
      .find((sender) => sender.id === id || sender.held.some((letter) => letter.id === id));
    if (row) {
      view.select(row.id, null, id);
      entered.taken();
    }
  }, [entered, view, junkOn]);
  const junkView = useJunkView({
    active: junkOn && !quarantine,
    rows: junk === NONE ? NO_JUNK : junk.visible,
    selected: above.selected("junk"),
    select: selectJunk,
    openBody: junk === NONE ? NO_BODY : junk.openBody,
    words,
    go,
    undo: beside.undo,
    oneColumn,
  });
  const count = view.rows.length + view.decided.length;
  const ready = junkOn
    ? junk.phase !== "loading"
    : emptyOf(segment, model, beside.facts, count).kind !== "loading";
  useSwitchEnded(route, ready);
  const walked = junkOn && !quarantine ? junkView : view;
  const picked = usePickedSenders({
    view,
    all,
    segment,
    phone: plan.device === "phone",
    keysHere: keysHere && walked === view && !view.full,
    onPick: junkOn ? () => setShelfPicked(true) : undefined,
    words,
  });
  useOptionalKeyBindings(keysHere ? picked.keys(walked.keys) : []);
  useZoneNav(useText("shortcuts"), { list: screenerListSteps(words, walked.step) });
  useRereadOnOpen(model.rereadWaiting);
  /* The reading column reads what the list shows; written after each draw, cleared when the list leaves. */
  useLayoutEffect(() => {
    above.cell.write({ ...view, quarantine });
  });
  useEffect(() => () => above.cell.write(null), [above.cell]);
  /* On one column an open sender stands over the list, and the dock leaves for its panel. */
  useSelectionBar(view.full || junkView.full);
  return {
    t,
    segment,
    go,
    phoneWindow,
    listScroller,
    cursor: walked === junkView ? junkView.openKey : view.openId,
    setShelfPicked,
    view,
    junk: junkOn ? junk : null,
    junkView,
    quarantine,
    picked,
  };
}

/** The head's field, in one place on all three sections; over the mail server's own Junk it asks that folder. */
function quickField(junk: ScreenerJunk | null, found: ScreenedSearch, phone: boolean, elsewhere: number) {
  return junk === null ? (
    <QuickFind place="screener" matched={saidMatches(found)} phone={phone} elsewhere={elsewhere} />
  ) : (
    <JunkFind value={junk.search.query} phone={phone} onChange={junk.search.setQuery} />
  );
}

/** Under the rows: what the field found nowhere, the rest of the mail after Enter, or the section's own end. */
function ListEnd({
  segment,
  found,
  view,
  elsewhere,
  go,
}: {
  segment: ScreenerSegment;
  found: ScreenedSearch;
  view: ScreenerView;
  elsewhere: ReturnType<typeof useQuickElsewhere>;
  go: (segment: ScreenerSegment) => void;
}) {
  return (
    <>
      {found.filtering ? <FoundNone segment={segment} found={found} go={go} /> : <Empty view={view} />}
      {segment === "waiting" ? <QuickElsewhere place="screener" rest={elsewhere} /> : null}
    </>
  );
}

function ScreenerPrompts({ view }: { view: ScreenerView }) {
  return (
    <>
      <BulkDecision view={view} />
      <Unsubscribe view={view} />
    </>
  );
}

export function ScreenerList(pane: PaneProps) {
  const found = useScreenedSearch(segmentOf(pane.route.sub));
  const {
    t,
    segment,
    go,
    phoneWindow,
    listScroller,
    cursor,
    setShelfPicked,
    view,
    junk,
    junkView,
    quarantine,
    picked,
  } = useScreenerList(pane, found);
  const elsewhere = useQuickElsewhere("screener", segment === "waiting");
  const junkOn = junk !== null;
  const providerReady =
    junk?.phase === "ready" &&
    junk.nextCursor === null &&
    junk.mailboxes.length > 0 &&
    junk.mailboxes.every((mailbox) => mailbox.window === "ok");
  /* An empty Junk folder stands aside for the letters ohmail kept, until words ask it. */
  const shelfFirst =
    providerReady && junk.items.length === 0 && view.rows.length > 0 && !junk.search.query.trim();
  /* The letters shown, without one just freed. Held ids cut at the server's cap keep the incomplete-page path. */
  const spamCount =
    providerReady && !junk.search.query && junk.held?.truncated !== true
      ? junk.visible.length + view.rows.length
      : undefined;
  /* On a phone an open sender takes the whole screen: while none does, no row is drawn open. */
  const phone = pane.plan.device === "phone";
  const { selection, verbs } = picked;
  const contact = useRowContact();
  const rowProps = { model: found.model, selection, contact };
  const asks = <ScreenerPrompts view={view} />;
  const quick = quickField(junk, found, phone, elsewhere.length);
  const empty = <ListEnd {...{ segment, found, view, elsewhere, go }} />;
  if (junkOn && junkView.full && junkView.open !== null)
    return <JunkLetter junk={junk} item={junkView.open} onBack={junkView.close} />;
  if (view.full && (!junkOn || quarantine))
    return (
      <>
        {view.failedOpen !== null ? (
          <Failed view={view} letter={view.failedOpen} />
        ) : (
          <Sender key={`${segment}:${view.openId ?? ""}`} view={view} phoneWindow={phoneWindow} />
        )}
        {asks}
      </>
    );
  const shelfView = {
    ...view,
    openId: quarantine ? view.openId : null,
    select: (id: string) => {
      setShelfPicked(true);
      view.select(id);
    },
  };
  return (
    <div className="sc-list" data-screener-list="">
      <ListColumn
        plan={pane.plan}
        phoneListPadding="top"
        head={
          <>
            <Head view={view} go={go} spamCount={spamCount} quick={quick} />
            <Notices view={view} />
            {junkOn && junk.sweep ? <QuarantineMove sweep={junk.sweep} /> : null}
          </>
        }
        foot={
          <SelectionFoot selection={selection}>
            <SelectionActions selection={selection} verbs={verbs} />
          </SelectionFoot>
        }
        scrollerRef={listScroller}
        cursor={cursor}
        picking={selection.active}
      >
        <Tools
          model={found.model}
          view={view}
          {...(junkOn ? { junkCount: spamCount ?? null } : { touch: pane.plan.pointer === "coarse" })}
        />
        {junkOn && !shelfFirst ? (
          <Junk
            scroller={listScroller}
            junk={junk}
            beside={view.rows.length}
            view={{
              ...junkView,
              select: (key) => {
                setShelfPicked(false);
                selection.clear();
                junkView.select(key);
              },
            }}
          />
        ) : null}
        {junkOn && !shelfFirst ? <ShelfHeading count={view.rows.length} /> : null}
        {junkOn && view.rows.length === 0 ? null : (
          <Rows
            scroller={listScroller}
            {...rowProps}
            label={junkOn ? t(shelfFirst ? "segSpam" : "quarantineShelf") : undefined}
            view={junkOn ? shelfView : view}
          />
        )}
        {junkOn ? null : empty}
        {segment === "waiting" ? <Tail /> : null}
      </ListColumn>
      <Applying progress={found.all.applying} />
      {contact.card}
      {asks}
    </div>
  );
}

/** Above ohmail's own shelf where it stands under the mail server's Junk. */
function ShelfHeading({ count }: { count: number }) {
  const t = useText("screener");
  return count > 0 ? <GroupHeading count={String(count)}>{t("quarantineShelf")}</GroupHeading> : null;
}

function Applying({ progress }: { progress: ScreenerState["applying"] }) {
  const t = useText("screener");
  return progress === null ? null : (
    <div className="sc-applying" role="status">
      <Spinner />
      <span>{t("applying", progress)}</span>
    </div>
  );
}

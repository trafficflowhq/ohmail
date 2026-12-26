import { RowPlaceMenu } from "../reader/actions/RowPlaceMenu.js";
import { useRowRoutes } from "../reader/contact/route-sender.js";
import { readSide, readTurn, useRowSwipe } from "../touch/index.js";
import { MailRow } from "../place-list/MailRowMenu.js";
/**
 * A STREAM PLACE'S LIST: the head with its count of new items, Pull new mail and Mark all read, one row per item, and
 * the line "Seen up to here", with when it was drawn, between what is new since the last visit and what is not. A row
 * draws no unread dot: newness is the place above the line. A press opens the item in the stream. On a phone's width
 * the place is the stream itself.
 */
import type { EngineMessage } from "@ohmail/wire";
import { useCallback, useContext, useRef, useState, type RefObject, type ReactNode } from "react";
import { useZoneNav } from "@ohmail/app-logic/keys";
import { PileNoteContext } from "@ohmail/app-logic/lists/pile-note";
import { useListWindow } from "@ohmail/app-logic/lists";
import { useStagedRowReveal } from "@ohmail/app-logic/ohbox";
import { lineStampOf, presentsUnread, useStreamModel, type StreamModel } from "@ohmail/app-logic/streams";
import { sentRowRecipient } from "@ohmail/app-logic/text/format";
import { useSentLabel } from "@ohmail/app-logic/text/row-copy";
import { Empty } from "@ohmail/ui/base";
import { GroupHeading, ListHead, Rows } from "@ohmail/ui/mail";
import { ProductSwitch } from "../frame/ProductSwitch.js";
import { useListPosition } from "../frame/list-position.js";
import type { PaneProps } from "../frame/contract.js";
import { ListActions, ListColumn, useListPull } from "../place-list/index.js";
import { cursorRowOf } from "../place-list/ListColumn.js";
import { QuickElsewhere, QuickFind, QuickNone } from "../place-list/QuickFind.js";
import { quickTerms, useQuickState } from "@ohmail/app-logic/lists/quick-find";
import { useQuickElsewhere } from "@ohmail/app-logic/lists/quick-elsewhere";
import { useRowPeople } from "../place-list/people.js";
import { useLocale, useText, type Text } from "../text/index.js";
import { OlderReceipts } from "./OlderReceipts.js";
import { PileNote } from "./PileNote.js";
import { StreamBackToTop } from "./StreamBackToTop.js";
import { StreamColumn } from "./StreamColumn.js";
import { StreamReplyContext, useStagedRow, useStreamStaged } from "./StreamAbove.js";
import { useStreamKeys } from "./keys.js";
import { receiptAmount, senderOf, stampOf, useStreamText } from "./words.js";
import "./stream.css";

import { MailSelectionFoot } from "../place-list/MailSelectionFoot.js";
import { useRowContact, type RowContact } from "../place-list/use-row-contact.js";
import { useMailRowSelection, type RowSelection } from "../place-list/use-row-selection.js";

function ItemRow({
  m,
  index,
  position,
  model,
  t,
  locale,
  answered,
  sentLabel,
  rowPeople,
  selection,
  contact,
}: {
  m: EngineMessage;
  index: number;
  position: { at: number; of: number };
  model: StreamModel;
  t: Text;
  locale: string;
  selection: RowSelection;
  contact: RowContact;
  answered?: EngineMessage;
  sentLabel: ReturnType<typeof useSentLabel>;
  rowPeople: ReturnType<typeof useRowPeople>;
}) {
  const message = useText("message");
  const who = senderOf(m);
  const unread = presentsUnread(m);
  const sent = answered && sentLabel(answered);
  const recipient = sent && answered ? sentRowRecipient(answered) : null;
  const shown = sent && answered ? answered : m;
  /* "Me → name" says the one it went to by address too, as a sender's row does; not for several. */
  const sentAddress = recipient?.extra === 0 && answered?.to?.[0]?.name ? recipient.address : undefined;
  const byline = sent?.label ?? who.name;
  const stamp = stampOf(shown.date, t, locale);
  /* The total rides with the row's words when the subject does not already carry it, so a reader hears it once. */
  const amount = model.place === "receipts" ? receiptAmount(m, model.textOf(m.id)) : undefined;
  const amountSaid = amount && !m.subject?.includes(amount) ? amount : null;
  const pick = selection.rowProps(m.id);
  const { selected, press } = useStagedRow(m.id, (model.openId ?? model.standingId) === m.id);
  const route = useRowRoutes(model.place === "news" ? "reads" : "receipts")(
    selection.active ? null : m,
    contact.screen(m),
  );
  const reader = useText("reader");
  const read = readSide(unread, reader, (to) => model.verbs?.bulkVerbs.run(to, [m.id]));
  const swipe = useRowSwipe(m.id, route ? { ...route, left: read } : {});
  return (
    <MailRow
      places={route?.places}
      turn={route && readTurn(read)}
      swipe={route ? swipe : undefined}
      {...pick}
      who={byline}
      address={sent ? sentAddress : who.address}
      {...rowPeople(m, recipient ?? who)}
      subject={m.subject || ""}
      preview={shown.snippet ?? undefined}
      when={shown.date ? model.stamp(shown.date) : ""}
      whenTitle={stamp.full}
      amount={amount}
      file={m.hasAttachments ? t("item.file") : undefined}
      open={selected}
      cursor={selected && !model.openId}
      stream
      unread={unread}
      actions={{
        message: m,
        verbs: model.verbs,
        screen: contact.screen(m),
        markUnread: () => model.markUnread(m.id),
      }}
      onOpen={() => press(() => model.open(m.id, false, true))}
      onKeyboardOpen={() => model.open(m.id, true, true)}
      listing={{
        name: m.subject ? `${byline}: ${m.subject}` : byline,
        selected: selection.ids.length ? pick.picked === true : selected,
        stop: selected,
        place: position,
        spoken: [t("item.keyboardOpen"), unread ? message("rowUnread") : null, amountSaid]
          .filter(Boolean)
          .join(". "),
      }}
      mark={{ id: m.id, index, unseen: m.unread }}
    />
  );
}

export function StreamList({ plan, keysHere }: PaneProps) {
  const model = useStreamModel();
  const t = useStreamText(model.place);
  useStreamKeys(keysHere, model.scroller, model, useStreamStaged());
  useZoneNav(useText("shortcuts"), {
    listFocusSelector: '.pl-list .oh-row-open:is([aria-current="true"], [aria-pressed="true"])',
  });
  const cursor = model.openId ?? model.standingId;
  const selection = useMailRowSelection(model.items, model.verbs, cursor, model.place);
  const elsewhere = useQuickElsewhere(model.place);
  const head = (
    <StreamHead
      model={model}
      dock={plan.rail === "dock"}
      phone={plan.device === "phone"}
      elsewhere={elsewhere.length}
    />
  );
  /* An empty stream's list says so, as the reference draws it; its reading column says All read. */
  const quick = quickTerms(useQuickState(model.place).words).length > 0;
  const empty =
    model.mayState && model.items.length === 0 && !quick ? <Empty label={t("stream.empty")} /> : null;
  /* On a phone the place is the stream itself, under its head. */
  if (plan.device === "phone")
    return empty === null ? (
      <div className="pl-list st-phone-list" data-stream-phone-list="">
        {head}
        <div className="pl-fill">
          <StreamColumn phone keysHere={keysHere} selection={selection}>
            {quick ? (
              <>
                <QuickNone place={model.place} matched={model.items.length} />
                <QuickElsewhere place={model.place} rest={elsewhere} />
              </>
            ) : null}
          </StreamColumn>
        </div>
        <MailSelectionFoot selection={selection} verbs={model.verbs} />
      </div>
    ) : (
      <ListColumn plan={plan} label={t("list.label")} head={head}>
        {empty}
      </ListColumn>
    );
  return (
    <StreamRowsList
      plan={plan}
      model={model}
      head={head}
      empty={empty}
      selection={selection}
      keysHere={keysHere}
      elsewhere={elsewhere}
    />
  );
}

function useRowsWindow(model: StreamModel, rowsRef: RefObject<HTMLDivElement | null>, line: number) {
  const cursor = model.openId === null ? -1 : model.items.findIndex((item) => item.id === model.openId);
  const slot = cursor + (line === 1 && cursor >= model.freshCount ? 1 : 0);
  const win = useListWindow({
    scrollerRef: rowsRef,
    count: model.items.length + line,
    slotOf: (id) => {
      const at = model.items.findIndex((item) => item.id === id);
      return at >= model.freshCount ? at + line : at;
    },
    cursor: model.openId === null ? undefined : { id: model.openId, index: slot },
    listKey: useQuickState(model.place).words,
  });
  useStagedRowReveal(useStreamStaged(), rowsRef, cursorRowOf, (id) => {
    const index = model.items.findIndex((item) => item.id === id);
    if (index >= 0) win.scrollTo(index >= model.freshCount ? index + line : index);
  });
  return win;
}

interface StreamRowsListProps {
  plan: PaneProps["plan"];
  model: StreamModel;
  head: ReactNode;
  empty: ReactNode;
  keysHere: boolean;
  selection: RowSelection;
  elsewhere: ReturnType<typeof useQuickElsewhere>;
}

/** Window the new rows, waterline and seen rows together, then render each run as its own list. */
function StreamRowsList({ plan, model, head, empty, keysHere, selection, elsewhere }: StreamRowsListProps) {
  const contact = useRowContact();
  const reply = useContext(StreamReplyContext);
  const sentLabel = useSentLabel(useText("ohbox"));
  const rowPeople = useRowPeople();
  const t = useStreamText(model.place);
  const locale = useLocale();
  const rowsRef = useRef<HTMLDivElement>(null);
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  const attach = useCallback((node: HTMLDivElement | null) => {
    rowsRef.current = node;
    setScroller(node);
  }, []);
  const cursor = model.items.find((item) => item.id === (model.openId ?? model.standingId));
  const fresh = model.freshCount;
  const seenCount = model.items.length - fresh;
  const line = model.lineShown && seenCount > 0 ? 1 : 0;
  const win = useRowsWindow(model, rowsRef, line);
  useListPosition({
    name: "receipts-rows",
    scroller: rowsRef,
    rowSelector: ".oh-row[data-id]",
    footerSelector: ".st-search-tail",
    ready: scroller !== null && model.items.length > 0,
    enabled: model.place === "receipts",
    seek(id) {
      const index = model.items.findIndex((item) => item.id === id);
      if (index < 0) return false;
      win.scrollTo(index >= fresh ? index + line : index);
      return true;
    },
  });
  const lineStamp = model.lineAt ? lineStampOf(model.lineAt, new Date(), locale) || undefined : undefined;
  const above: ReactNode[] = [];
  const below: ReactNode[] = [];
  let lineNode: ReactNode = null;
  for (let w = win.start; w < win.end; w++) {
    if (line === 1 && w === fresh) {
      lineNode = (
        <div data-index={w}>
          <GroupHeading count={lineStamp}>{t("waterline.label")}</GroupHeading>
        </div>
      );
      continue;
    }
    const past = line === 1 && w > fresh;
    const index = w - (past ? 1 : 0);
    const m = model.items[index];
    if (m) {
      const position = past
        ? { at: index - fresh + 1, of: seenCount }
        : { at: index + 1, of: line === 1 ? fresh : model.items.length };
      (past ? below : above).push(
        <ItemRow
          key={m.id}
          m={m}
          index={w}
          position={position}
          model={model}
          t={t}
          locale={locale}
          answered={reply?.conversations.get(m.id)?.messages.at(-1)}
          sentLabel={sentLabel}
          rowPeople={rowPeople}
          selection={selection}
          contact={contact}
        />,
      );
    }
  }
  return (
    <ListColumn
      plan={plan}
      label={t("list.label")}
      scrollerRef={attach}
      cursor={model.openId}
      head={head}
      foot={
        <>
          <div data-stream-list-top="">
            <StreamBackToTop
              scroller={scroller}
              keysHere={keysHere}
              onPress={() => scroller?.scrollTo({ top: 0 })}
              lifted={selection.active}
            />
          </div>
          <MailSelectionFoot selection={selection} verbs={model.verbs} />
        </>
      }
    >
      <div aria-hidden data-window-top="" style={{ height: win.padTop }} />
      {above.length > 0 ? (
        <Rows label={t("list.label")} many>
          {above}
        </Rows>
      ) : null}
      {lineNode}
      {below.length > 0 ? (
        <Rows label={t("waterline.label")} many>
          {below}
        </Rows>
      ) : null}
      {win.padBottom > 0 ? <div aria-hidden style={{ height: win.padBottom }} /> : null}
      {model.hasOlderReceipts && win.end === model.items.length + line ? (
        <OlderReceipts oldest={model.items.at(-1)} />
      ) : null}
      <QuickNone place={model.place} matched={model.items.length} />
      {!selection.active && cursor ? (
        <RowPlaceMenu key={cursor.id} letter={cursor} scroller={rowsRef} />
      ) : null}
      <QuickElsewhere place={model.place} rest={elsewhere} />
      {empty}
      {contact.card}
    </ListColumn>
  );
}

function StreamHead({
  model,
  dock,
  phone,
  elsewhere,
}: {
  model: StreamModel;
  dock: boolean;
  phone: boolean;
  elsewhere: number;
}) {
  const pileNote = useContext(PileNoteContext);
  const since = useText("stream");
  const compact = useText("ohbox");
  const markAll = useText("markAll");
  const t = useStreamText(model.place);
  const pull = useListPull(true);
  const fresh = model.freshCount;
  const unread = model.items.filter((m) => m.unread).length;
  /* What Mark all read turns: the unread letters, or the ones new since the last visit. Its name, and its tip. */
  const count = unread > 0 ? unread : model.lineShown ? fresh : 0;
  const which = unread > 0 ? "" : "Fresh";
  const clear = count > 0 ? markAll(`aria${which}`, { count }) : undefined;
  const tip = count > 0 ? markAll(`tip${which}`, { count }) : undefined;
  return (
    <>
      <ListHead
        title={t("title")}
        hot={model.mayState && model.newCount > 0}
        lead={dock ? <ProductSwitch kind="round" /> : undefined}
        below={
          <QuickFind place={model.place} matched={model.items.length} phone={phone} elsewhere={elsewhere} />
        }
        asideClassName="st-head-end"
        aside={
          <>
            {model.mayState ? (
              <span className={model.newCount > 0 ? "oh-listhead-count" : undefined}>
                <span className="oh-vh">{since("newSince", { count: model.newCount })}</span>
                {model.newCount > 0 ? (
                  <span aria-hidden="true">{compact("newSince", { count: model.newCount })}</span>
                ) : null}
              </span>
            ) : null}
            <ListActions
              pull={pull}
              markAll={{
                spoken: model.mayState ? clear : undefined,
                tip: model.mayState ? tip : undefined,
                disabled: !model.mayState || clear === undefined,
                clear: model.mayState && clear === undefined,
                onPress: model.markAllRead,
              }}
            />
          </>
        }
      />
      {pileNote ? <PileNote offer={pileNote} pileLabel={t("title")} /> : null}
    </>
  );
}

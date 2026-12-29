import { MailRow } from "../place-list/MailRowMenu.js";
/**
 * THE ONE LIST OF RESULTS. The device's first paint is windowed: the matches, then the closest words under their
 * heading. Once the store answered, its rows replace them in place, as a window over the walked slots: a result, a
 * place owed until its page lands, or nothing where a row was deleted. Each result is a list item that carries its
 * place in the list (`aria-setsize`, `aria-posinset`) and the marks a reading finds it by (`data-hit`, `data-index`)
 * around the kit's row, which stays a button; the cursor is the item's `aria-current` and the row's own mark. A
 * result is a conversation, keyed by it: the matching letter that stands for it, with the conversation's squares.
 */
import { Fragment, type ReactNode } from "react";
import type { SearchHit } from "@ohmail/client-engine";
import { searchConversationKeyOf, type SearchListModel } from "@ohmail/app-logic/search";
import { sentRowRecipient } from "@ohmail/app-logic/text/format";
import { useSentLabel } from "@ohmail/app-logic/text/row-copy";
import { GroupHeading, ListLine, Row } from "@ohmail/ui/mail";
import { RowSlice } from "../place-list/WindowRows.js";
import { ReadState } from "../text/ReadState.js";
import { useText } from "../text/index.js";
import type { SearchBeside } from "./beside.js";
import { hitWho, markedSubject } from "./row-words.js";
import { SearchSort } from "./SearchSort.js";

import type { RowContact } from "../place-list/use-row-contact.js";
import type { RowSelection } from "../place-list/use-row-selection.js";
import { ConversationSquares } from "../place-list/ConversationSquares.js";
import { SquaresRoomContext, useSquaresRoom } from "../ohbox/squares-run.js";

/** The owed slot's row stands for nobody. */
const OWED_PEOPLE: readonly [] = [];

export function SearchResults({
  model,
  beside,
  openId,
  count,
  selection,
  contact,
}: {
  model: SearchListModel;
  beside: SearchBeside;
  /** The letter open in the reading column, if any. */
  openId: string | null;
  /** The count beside Results, as it is printed. */
  count?: string;
  selection?: RowSelection;
  contact?: RowContact;
}) {
  const t = useText("search");
  const squareRoom = useSquaresRoom(model.scrollerRef);
  const exactCount = model.similarFrom ?? model.length;
  const item = (hit: SearchHit, i: number, similar: boolean, placed: boolean, rank?: number): ReactNode => {
    const conversation = searchConversationKeyOf(hit.message);
    const open = openId !== null && (hit.message.id === openId || conversation === model.openKey);
    const fallback = placed ? model.setSize : i < exactCount ? exactCount : model.length - exactCount;
    return (
      <div
        key={conversation}
        role="listitem"
        className="sr-hit"
        data-hit={hit.message.id}
        data-index={i}
        aria-setsize={fallback}
        aria-posinset={rank ?? (placed || i < exactCount ? i + 1 : i + 1 - exactCount)}
        aria-current={(openId === null ? i === model.cursor : open) ? "true" : undefined}
        data-similar={similar ? "hit" : undefined}
      >
        <SearchHitRow
          hit={hit}
          position={rank ?? i + 1}
          beside={beside}
          cursor={i === model.cursor}
          open={open}
          onOpen={model.open}
          selection={selection}
          contact={contact}
        />
      </div>
    );
  };
  const group = (rows: ReactNode[], similar: boolean, hot: boolean, leading: boolean, placed: boolean) => (
    <Fragment key={similar ? "similar" : "exact"}>
      <GroupHeading
        count={leading ? count : undefined}
        aside={leading ? <SearchSort model={model} /> : undefined}
        hot={hot}
      >
        {similar ? t("similarHead") : t("results")}
      </GroupHeading>
      {similar && model.partsSaid ? <ListLine fine>{t("saidPart")}</ListLine> : null}
      <RowSlice
        label={similar ? t("similarHead") : t("aria")}
        items={rows}
        drawn={{
          start: 0,
          top: leading ? model.window.padTop : undefined,
          bottom: placed || similar || model.window.end <= exactCount ? model.window.padBottom : undefined,
        }}
      >
        {(row) => row}
      </RowSlice>
    </Fragment>
  );

  const rooms = (list: ReactNode): ReactNode => (
    <SquaresRoomContext.Provider value={squareRoom}>{list}</SquaresRoomContext.Provider>
  );
  if (model.listing === "store") {
    /* THE STORE'S LIST: the walker's slots in the window. */
    const slots: ReactNode[] = [];
    let hot = false;
    for (let i = model.window.start; i < model.window.end; i++) {
      const s = model.slotAt(i);
      if (s.kind === "gone") slots.push(<div key={`g${i}`} data-index={i} className="sr-gone" aria-hidden />);
      else if (s.kind === "owed")
        slots.push(
          <div key={`p${i}`} data-index={i} className="sr-owed" aria-hidden inert>
            <Row who="" people={OWED_PEOPLE} subject="" />
          </div>,
        );
      else {
        hot ||= s.hit.message.unread;
        slots.push(item(s.hit, i, model.similar, true, s.spokenRank));
      }
    }
    return rooms(group(slots, model.similar, hot, true, true));
  }
  /* THE DEVICE'S PAINT, windowed: the matches under Results, then the closest words under their own heading. */
  const exact: ReactNode[] = [];
  const near: ReactNode[] = [];
  let exactHot = false;
  let nearHot = false;
  for (let i = model.window.start; i < model.window.end; i++) {
    const s = model.slotAt(i);
    if (s.kind !== "hit") continue;
    const after = model.similarFrom !== null && i >= model.similarFrom;
    if (after) nearHot ||= s.hit.message.unread;
    else exactHot ||= s.hit.message.unread;
    (after ? near : exact).push(item(s.hit, i, s.similar, false));
  }
  return rooms(
    <>
      {exact.length > 0 ? group(exact, false, exactHot, true, false) : null}
      {near.length > 0 ? group(near, true, nearHot, exact.length === 0, false) : null}
    </>,
  );
}

/** One result on the kit's row: who, the address under the name, the subject with its match marked, where and when. */
export function SearchHitRow({
  hit,
  position,
  beside,
  cursor,
  open,
  onOpen,
  selection,
  contact,
}: {
  hit: SearchHit;
  /** The result's own number in the list, so its pick stays a distinct name while the window scrolls. */
  position: number;
  beside: SearchBeside;
  cursor: boolean;
  open: boolean;
  onOpen: (hit: SearchHit) => void;
  selection?: RowSelection;
  contact?: RowContact;
}) {
  const m = hit.message;
  /* The clip's word and an own letter's label are read from the lists' own catalogue, as their rows read them. */
  const ohbox = useText("ohbox");
  const sent = useSentLabel(ohbox)(m);
  const to = sent === null ? null : sentRowRecipient(m);
  const who = hitWho(
    hit,
    beside.words,
    sent !== null && to !== null ? { label: sent.label, recipient: to } : null,
  );
  const cut = markedSubject(m.subject, hit);
  const marks = beside.marks?.(m);
  /* The fragments stay for the eye, hidden from the name; the whole subject is said once beside them. */
  const subject =
    cut === null ? (
      <>{m.subject}</>
    ) : (
      <>
        <span aria-hidden="true">
          {cut.before}
          <mark className="sr-match">{cut.marked}</mark>
          {cut.after}
        </span>
        <span className="oh-vh">{m.subject}</span>
      </>
    );
  const pick = selection?.rowProps(m.id);
  return (
    <MailRow
      {...pick}
      selection={
        pick?.selection ? { ...pick.selection, label: pick.selection.label + " · " + position } : undefined
      }
      who={who.who}
      address={who.address}
      people={who.people}
      subject={subject}
      preview={m.snippet || undefined}
      when={beside.words.stamp(m)}
      where={beside.words.place(m)}
      file={m.hasAttachments ? ohbox("row.file") : undefined}
      squares={marks ? <ConversationSquares marks={marks} /> : <ReadState unread={m.unread} />}
      unread={m.unread}
      cursor={cursor}
      open={open}
      actions={{ message: m, verbs: beside.selection?.verbs, screen: contact?.screen(m), conversation: true }}
      onOpen={() => onOpen(hit)}
    />
  );
}

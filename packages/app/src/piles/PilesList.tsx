import { RowPlaceMenu } from "../reader/actions/RowPlaceMenu.js";
import { useRowRoutes } from "../reader/contact/route-sender.js";
import { useRowSwipe } from "../touch/index.js";
import { MailRow } from "../place-list/MailRowMenu.js";
/**
 * THE PILES' LIST: one view, Triage, three piles. The switch with its counts heads each (the rail keeps all three); Answer
 * Later carries the Reply Run (`f`); a Resurface row says when it is back and carries Done. An empty pile says so
 * once, in its list. A press opens the letter in the reader's column; the row the list's walk stands on is marked.
 */
import { useRef } from "react";
import { useListWindow } from "@ohmail/app-logic/lists";
import { useKeyBindings } from "@ohmail/app-logic/keys";
import { usePilesModel, type PileId, type PileRow, type PilesModel } from "@ohmail/app-logic/piles";
import { Button, Empty, Seg } from "@ohmail/ui/base";
import { ListHead, Rows } from "@ohmail/ui/mail";
import type { PaneProps } from "../frame/contract.js";
import { useFrame } from "../frame/index.js";
import { ListColumn, ListMenu } from "../place-list/index.js";
import { QuickElsewhere, QuickFind, QuickNone } from "../place-list/QuickFind.js";
import { quickTerms, useQuickState } from "@ohmail/app-logic/lists/quick-find";
import { useQuickElsewhere } from "@ohmail/app-logic/lists/quick-elsewhere";
import { useRowPeople } from "../place-list/people.js";
import { useLocale, useText, type Text } from "../text/index.js";
import { backStamp } from "./words.js";

import { MailSelectionFoot } from "../place-list/MailSelectionFoot.js";
import { useRowContact, type RowContact } from "../place-list/use-row-contact.js";
import { useRowSelection, type RowSelection } from "../place-list/use-row-selection.js";

function PileItem({
  row,
  selection,
  contact,
  index,
  model,
  tl,
  locale,
  rowPeople,
}: {
  row: PileRow;
  selection: RowSelection;
  contact: RowContact;
  index: number;
  model: PilesModel;
  tl: Text;
  locale: string;
  rowPeople: ReturnType<typeof useRowPeople>;
}) {
  const m = row.message;
  const who = m ? { name: m.from.name?.trim() || m.from.address, address: m.from.address } : null;
  const back = row.entry.resurfaceAt ? backStamp(row.entry.resurfaceAt, tl, locale) : null;
  const name = who?.name ?? row.entry.title;
  const subject = m?.subject || row.entry.subtitle || row.entry.title;
  const open = m !== null && model.cursor === m.id;
  const pick = selection.rowProps(row.key);
  const route = useRowRoutes(null)(selection.active ? null : m, m ? contact.screen(m) : undefined);
  const read = useText("reader")("verb.markRead");
  const swipe = useRowSwipe(
    row.key,
    route && m
      ? {
          ...route,
          left: { label: read, icon: "read", press: () => model.verbs?.bulkVerbs.run("read", [m.id]) },
        }
      : {},
  );
  return (
    <MailRow
      places={route?.places}
      swipe={route ? swipe : undefined}
      {...pick}
      {...(m ? contact.rowProps(m.from, m.id) : {})}
      who={name}
      address={who?.address}
      {...(m && who ? rowPeople(m, who) : { people: [] })}
      subject={subject}
      preview={row.entry.preview ?? m?.snippet ?? undefined}
      when={back ?? (m?.date ? model.stamp(m.date) : undefined)}
      unread={m?.unread}
      open={open}
      own={
        model.pile === "resurface" && m
          ? { label: tl("row.done"), icon: "check", onPress: () => model.done(row) }
          : undefined
      }
      actions={
        m
          ? { message: m, filingIds: row.entry.memberIds, verbs: model.verbs, screen: contact.screen(m) }
          : undefined
      }
      menuItems={
        m && model.pile === "resurface"
          ? () => [{ label: tl("row.done"), icon: "check", onPress: () => model.done(row) }]
          : undefined
      }
      onOpen={m ? () => model.open(row) : undefined}
      listing={{
        name: `${name}: ${subject}`,
        selected: selection.ids.length ? pick.picked === true : open,
        stop: open,
        place: { at: index + 1, of: model.rows.length },
      }}
      mark={{ id: row.key, index }}
    />
  );
}

export function PilesList({ plan }: PaneProps) {
  const model = usePilesModel();
  return <PileColumn key={model.pile} plan={plan} model={model} />;
}

/** The rows a pick can hold: those with a letter. */
const pickable = (rows: PilesModel["rows"]) =>
  rows.flatMap(({ key, message }) => (message ? [{ id: key }] : []));

function PileColumn({ plan, model }: { plan: PaneProps["plan"]; model: PilesModel }) {
  const scroller = useRef<HTMLDivElement>(null);
  const selection = useRowSelection(pickable(model.rows), undefined, model.cursor);
  const contact = useRowContact();
  const { cursor } = model;
  const selected = model.rows.find((row) => row.key === cursor)?.message;
  const win = useListWindow({
    scrollerRef: scroller,
    count: model.rows.length,
    cursor:
      cursor === null ? undefined : { id: cursor, index: model.rows.findIndex((row) => row.key === cursor) },
  });
  const { commands } = useFrame();
  const t = useText(model.pile);
  const triage = useText("triage");
  const tl = useText("later");
  const tp = useText("parked");
  const tr = useText("resurface");
  const locale = useLocale();
  const rowPeople = useRowPeople();
  const runs = model.run.canStart;
  /* The list is inside the key provider even when its model is supplied above the frame. */
  useKeyBindings(
    model.pile === "later"
      ? [
          {
            chord: "f",
            group: "message",
            label: triage("keyReplyRun"),
            disabled: !runs,
            run: model.run.start,
          },
        ]
      : [],
  );
  /* Each pile's number is part of its segment's words, a pile with nothing as 0; while the mailbox is not settled
     the switch says the piles' names alone. */
  const segment = (name: string, count: number) =>
    model.mayState ? tl("switch.segment", { name, count }) : name;
  const options: { value: PileId; label: string }[] = [
    { value: "later", label: segment(tl("title"), model.counts.later) },
    { value: "parked", label: segment(tp("title"), model.counts.parked) },
    { value: "resurface", label: segment(tr("title"), model.counts.resurface) },
  ];
  const quick = quickTerms(useQuickState(model.pile).words).length > 0;
  const elsewhere = useQuickElsewhere(model.pile);
  return (
    <ListColumn
      plan={plan}
      cursor={model.cursor}
      foot={<MailSelectionFoot selection={selection} verbs={model.verbs} done={model.pile === "resurface"} />}
      scrollerRef={scroller}
      manualScrollAnchor={win.end - win.start < model.rows.length}
      head={
        <ListHead
          title={triage("title")}
          aside={
            <>
              {runs ? (
                <Button kind="two" size="s" icon="spark" shortcut="f" keyHint="f" onPress={model.run.start}>
                  {tl("run.start")}
                </Button>
              ) : null}
              <ListMenu label={triage("list.menu")} mail />
            </>
          }
          below={
            <Seg
              label={tl("switch.label")}
              options={options}
              value={model.pile}
              onChange={(pile) => commands.go({ place: pile })}
            />
          }
          search={
            <QuickFind
              place={model.pile}
              matched={model.rows.length}
              phone={plan.device === "phone"}
              elsewhere={elsewhere.length}
            />
          }
        />
      }
    >
      {model.mayState && model.rows.length === 0 ? (
        quick ? (
          <QuickNone place={model.pile} matched={0} />
        ) : (
          <Empty label={t("empty")} />
        )
      ) : (
        <Rows label={t("title")} many>
          <div aria-hidden data-window-top="" style={{ height: win.padTop }} />
          {model.rows.slice(win.start, win.end).map((row, offset) => (
            <PileItem
              key={row.key}
              row={row}
              selection={selection}
              contact={contact}
              index={win.start + offset}
              model={model}
              tl={tl}
              locale={locale}
              rowPeople={rowPeople}
            />
          ))}
          {win.padBottom > 0 ? <div aria-hidden style={{ height: win.padBottom }} /> : null}
        </Rows>
      )}
      {!selection.active && selected ? (
        <RowPlaceMenu key={selected.id} letter={selected} scroller={scroller} />
      ) : null}
      <QuickElsewhere place={model.pile} rest={elsewhere} />
      {contact.card}
    </ListColumn>
  );
}

import { RowPlaceMenu } from "../reader/actions/RowPlaceMenu.js";
import { useRowRoutes } from "../reader/contact/route-sender.js";
import { readSide, readTurn, useRowSwipe } from "../touch/index.js";
import { useListStop } from "../place-list/list-stop.js";
import { MailRow } from "../place-list/MailRowMenu.js";
import { drawnOf, RowSlice } from "../place-list/WindowRows.js";
/**
 * THE PILES' LIST: Later, Parked and Resurface, each its own list under its own name, headed as the Ohbox and the
 * streams are (the name, the list's tools, its field); the rail moves between them and keeps their counts. Later
 * carries the Reply Run (`f`); a Resurface row says when it is back and carries Done. An empty pile says so once, in
 * its list. A press opens the letter in the reader's column; the row the list's walk stands on is marked.
 */
import { useRef } from "react";
import { useListWindow } from "@ohmail/app-logic/lists";
import { useKeyBindings } from "@ohmail/app-logic/keys";
import { usePilesModel, type PileRow, type PilesModel } from "@ohmail/app-logic/piles";
import { letterStampInstant } from "@ohmail/app-logic/reader";
import { senderName } from "@ohmail/app-logic/text/format";
import { Button, Empty } from "@ohmail/ui/base";
import { ListHead } from "@ohmail/ui/mail";
import type { PaneProps } from "../frame/contract.js";
import { ProductSwitch } from "../frame/ProductSwitch.js";
import { ListColumn, ListMenu } from "../place-list/index.js";
import { unreadIdsOf } from "../place-list/mark-all-read.js";
import { QuickElsewhere, QuickFind, QuickNone } from "../place-list/QuickFind.js";
import { quickTerms, useQuickState } from "@ohmail/app-logic/lists/quick-find";
import { useQuickElsewhere } from "@ohmail/app-logic/lists/quick-elsewhere";
import { useRowPeople } from "../place-list/people.js";
import { useLocale, useText, type Text } from "../text/index.js";
import { backStamp } from "./words.js";

import { MailSelectionFoot } from "../place-list/MailSelectionFoot.js";
import { useRowContact, type RowContact } from "../place-list/use-row-contact.js";
import { useMailRowSelection, type RowSelection } from "../place-list/use-row-selection.js";

function PileItem({
  row,
  selection,
  contact,
  index,
  stop,
  model,
  tl,
  locale,
  rowPeople,
}: {
  row: PileRow;
  selection: RowSelection;
  contact: RowContact;
  index: number;
  stop: boolean;
  model: PilesModel;
  tl: Text;
  locale: string;
  rowPeople: ReturnType<typeof useRowPeople>;
}) {
  const m = row.message;
  const who = m ? { name: senderName(m), address: m.from.address } : null;
  const back = row.entry.resurfaceAt ? backStamp(row.entry.resurfaceAt, tl, locale, model.now) : null;
  const instant = m && back === null ? letterStampInstant(m) : null;
  const when = back ?? (instant ? model.stamp(instant) : undefined);
  const name = who?.name ?? row.entry.title;
  const subject = m?.subject || row.entry.subtitle || row.entry.title;
  const open = m !== null && model.cursor === m.id;
  const pick = selection.rowProps(row.key);
  const route = useRowRoutes(null)(selection.active ? null : m, m ? contact.screen(m) : undefined);
  const reader = useText("reader");
  const ohbox = useText("ohbox");
  const read = m && readSide(m.unread, reader, (to) => model.verbs?.bulkVerbs.run(to, [m.id]));
  const swipe = useRowSwipe(row.key, route && read ? { ...route, left: read } : {});
  return (
    <MailRow
      places={route?.places}
      turn={route && read ? readTurn(read) : undefined}
      swipe={route ? swipe : undefined}
      {...pick}
      who={name}
      address={who?.address}
      {...(m && who ? rowPeople(m, who) : { people: [] })}
      subject={subject}
      preview={row.entry.preview ?? m?.snippet ?? undefined}
      when={when}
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
        name: subject ? `${name}: ${subject}` : name,
        /* The day and the hour stand beside the button, not in it: said here, as an Ohbox row says when it came. */
        spoken: [when, m && (m.unread ? ohbox("row.unread") : ohbox("row.read"))].filter(Boolean).join(" · "),
        selected: selection.ids.length ? pick.picked === true : open,
        stop: open || stop,
        place: { at: index + 1, of: model.rows.length },
      }}
      mark={{ id: row.key, index }}
    />
  );
}

export function PilesList({ plan, route }: PaneProps) {
  const model = usePilesModel();
  return <PileColumn key={model.pile} plan={plan} route={route} model={model} />;
}

/** The rows a pick can hold: those with a letter. */
const pickable = (rows: PilesModel["rows"]) => rows.flatMap(({ message }) => (message ? [message] : []));

function PileColumn({ plan, route, model }: Pick<PaneProps, "plan" | "route"> & { model: PilesModel }) {
  const scroller = useRef<HTMLDivElement>(null);
  const selection = useMailRowSelection({ ...model, rows: pickable(model.rows) }, { plan, route });
  const contact = useRowContact();
  const { cursor } = model;
  const selected = model.rows.find((row) => row.key === model.walk.menuTarget)?.message;
  /* The pile's own words: a changed filter makes the list another list, and nothing of the last one
     is held into it. The column remounts per pile, so a pile change needs no key here. */
  const win = useListWindow({
    scrollerRef: scroller,
    count: model.rows.length,
    cursor:
      cursor === null ? undefined : { id: cursor, index: model.rows.findIndex((row) => row.key === cursor) },
    listKey: useQuickState(model.pile).words,
  });
  const drawn = model.rows.slice(win.start, win.end);
  const stop = useListStop(
    drawn.map((row) => row.key),
    drawn.find((row) => row.message !== null && row.message.id === cursor)?.key ?? null,
  );
  const triage = useText("triage");
  const tl = useText("later");
  const tp = useText("parked");
  const tr = useText("resurface");
  /* Each pile's own words: its name heads the list, as the rail names it. */
  const t = { later: tl, parked: tp, resurface: tr }[model.pile];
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
          title={t("title")}
          hot={model.rows.some((row) => row.message?.unread === true)}
          lead={plan.rail === "dock" ? <ProductSwitch kind="round" /> : undefined}
          aside={
            <>
              {runs ? (
                <Button kind="two" size="s" icon="spark" shortcut="f" keyHint="f" onPress={model.run.start}>
                  {tl("run.start")}
                </Button>
              ) : null}
              <ListMenu
                label={triage("list.menu")}
                mail
                unread={unreadIdsOf(model.rows.flatMap((row) => (row.message ? [row.message] : [])))}
              />
            </>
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
          <Empty label={t("empty")} announceLabel />
        )
      ) : (
        <RowSlice label={t("title")} items={drawn} drawn={drawnOf(win, model.rows.length)}>
          {(row, index) => (
            <PileItem
              key={row.key}
              stop={row.key === stop}
              {...{ row, index, selection, contact, model, tl, locale, rowPeople }}
            />
          )}
        </RowSlice>
      )}
      {!selection.active && selected ? (
        <RowPlaceMenu key={selected.id} letter={selected} scroller={scroller} />
      ) : null}
      <QuickElsewhere place={model.pile} rest={elsewhere} />
      {contact.card}
    </ListColumn>
  );
}

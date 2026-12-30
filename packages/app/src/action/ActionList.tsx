/**
 * ACTION'S LIST: its name with the hot dot while something is unread, Pull new mail and Mark all read, then New
 * (unread) and Earlier (read), one row a letter at the Ohbox's own height. A row says where the letter came from as a
 * muted word on its first line, and what to do in the preview's place, one line, the date it is due whole at its end.
 * Under the pointer or the keys a row offers Done (under New) and Not action over its first line; under a finger it is
 * swiped: the read side Done, the other Not action.
 */
import { useListFind } from "../place-list/QuickFind.js";
import { Fragment, useRef } from "react";
import type { EngineMessage } from "@ohmail/wire";
import { useActionModel, type ActionModel } from "@ohmail/app-logic/action";
import { letterStampInstant } from "@ohmail/app-logic/reader";
import { senderName } from "@ohmail/app-logic/text/format";
import { Empty } from "@ohmail/ui/base";
import { GroupHeading, ListHead, Rows } from "@ohmail/ui/mail";
import type { PaneProps } from "../frame/contract.js";
import { ProductSwitch } from "../frame/ProductSwitch.js";
import { ListActions, ListColumn, useListPull } from "../place-list/index.js";
import { useListStop } from "../place-list/list-stop.js";
import { MailRow } from "../place-list/MailRowMenu.js";
import { unreadIdsOf, useMarkAllRead } from "../place-list/mark-all-read.js";
import { useRowPeople } from "../place-list/people.js";
import { useMovingRows } from "../place-list/use-moving-rows.js";
import { useRowContact, type RowContact } from "../place-list/use-row-contact.js";
import { useLocale, useText, type Text } from "../text/index.js";
import { useRowSwipe } from "../touch/index.js";
import { dueDay } from "./due.js";

export function ActionList({ plan }: PaneProps) {
  const model = useActionModel();
  const t = useText("action");
  const contact = useRowContact();
  const groups = [
    { id: "new", rows: model.fresh },
    { id: "earlier", rows: model.earlier },
  ] as const;
  const total = model.list.rows.length;
  const stop = useListStop(
    groups.flatMap(({ rows }) => rows.map((m) => m.id)),
    model.list.cursor,
  );
  const find = useListFind("action", total, plan.device === "phone");
  /* A row that leaves or moves between New and Earlier: the rows around it glide to their places. */
  const scroller = useRef<HTMLDivElement | null>(null);
  useMovingRows(
    scroller,
    `${model.fresh.map((m) => m.id).join(",")}|${model.earlier.map((m) => m.id).join(",")}`,
  );
  return (
    <ListColumn
      scrollerRef={scroller}
      head={
        <ListHead
          title={t("title")}
          below={find.field}
          hot={(model.unread ?? 0) > 0}
          lead={plan.rail === "dock" ? <ProductSwitch kind="round" /> : undefined}
          aside={<ActionHeadActions model={model} />}
        />
      }
      plan={plan}
      cursor={model.list.cursor}
    >
      {groups.map(({ id, rows }, g) =>
        rows.length === 0 ? null : (
          <Fragment key={id}>
            <GroupHeading count={String(rows.length)} hot={rows.some((m) => m.unread)}>
              {t(`group.${id}`)}
            </GroupHeading>
            <Rows label={t(`group.${id}`)} many={false}>
              {rows.map((m, k) => (
                <ActionRow
                  key={m.id}
                  model={model}
                  m={m}
                  index={(g === 0 ? 0 : model.fresh.length) + k}
                  stop={m.id === stop}
                  at={k + 1}
                  of={rows.length}
                  contact={contact}
                  t={t}
                />
              ))}
            </Rows>
          </Fragment>
        ),
      )}
      {find.tail}
      {!find.filtering && model.empty ? <Empty label={t("empty")} announceLabel /> : null}
      {contact.card}
    </ListColumn>
  );
}

function ActionHeadActions({ model }: { model: ActionModel }) {
  const t = useText("markAll");
  const pull = useListPull(true);
  const markAll = useMarkAllRead();
  const unread = unreadIdsOf(model.list.rows);
  const none = unread.length === 0;
  return (
    <ListActions
      pull={pull}
      markAll={
        markAll && {
          spoken: none ? undefined : t("aria", { count: unread.length }),
          tip: none ? undefined : t("tip", { count: unread.length }),
          disabled: none,
          clear: model.unread === 0,
          onPress: () => markAll(unread),
        }
      }
    />
  );
}

function ActionRow({
  model,
  m,
  index,
  stop,
  at,
  of,
  contact,
  t,
}: {
  model: ActionModel;
  m: EngineMessage;
  index: number;
  stop: boolean;
  at: number;
  of: number;
  contact: RowContact;
  t: Text;
}) {
  const locale = useLocale();
  const rowPeople = useRowPeople();
  const name = senderName(m);
  const open = m.id === model.list.cursor;
  const ask = m.needsAction;
  const due = ask?.deadline ? t("row.by", { date: dueDay(locale, ask.deadline) }) : undefined;
  const file = m.hasAttachments ? t("row.file") : undefined;
  const instant = letterStampInstant(m);
  const done = model.doneOffered(m) ? { label: t("row.done"), icon: "check" as const } : null;
  const notAction = model.answers ? { label: t("row.notAction"), icon: "x" as const } : null;
  const swipe = useRowSwipe(m.id, {
    left: done ? { ...done, press: () => model.done(m) } : undefined,
    right: notAction ? { ...notAction, press: () => model.notAction(m) } : undefined,
  });
  const quicks = [
    ...(done ? [{ ...done, onPress: () => model.done(m) }] : []),
    ...(notAction ? [{ ...notAction, onPress: () => model.notAction(m) }] : []),
  ];
  return (
    <MailRow
      who={name}
      address={m.from.address}
      {...rowPeople(m, { name, address: m.from.address })}
      subject={m.subject}
      ask={ask ? { what: ask.reason, due } : undefined}
      preview={ask ? undefined : (m.snippet ?? undefined)}
      when={instant ? model.stamp(instant) : undefined}
      where={model.origin(m)}
      file={file}
      unread={m.unread}
      open={open}
      quicks={quicks}
      quickAtHead
      swipe={swipe}
      onOpen={() => model.list.press(m.id)}
      actions={{
        message: m,
        done: done ? () => model.done(m) : undefined,
        verbs: model.list.verbs,
        screen: contact.screen(m),
      }}
      listing={{
        name: m.subject ? `${name}: ${m.subject}` : name,
        spoken: [ask?.reason, due, m.unread ? t("row.unread") : t("row.read"), file]
          .filter(Boolean)
          .join(", "),
        selected: open,
        stop,
        place: { at, of },
      }}
      mark={{ id: m.id, unseen: m.unread, index }}
    />
  );
}

import { useRef, useState, type KeyboardEventHandler, type RefObject } from "react";
import { CalendarList } from "../calendar/patterns.js";
import {
  Button,
  Dot,
  Empty,
  Menu,
  MenuGroup,
  MenuItem,
  RefusalLine,
  Slot,
  Tag,
  useReplacementFocus,
} from "@ohmail/ui/base";
import { CalendarSquare, SidePanel, type CalendarTone } from "@ohmail/ui/calendar";
import { ActionPanel } from "@ohmail/ui/mail";
import type { CalendarPanelProps } from "../frame/contract.js";
import type {
  InvitationAnswer,
  InvitationGroups,
  InvitationRow,
} from "@ohmail/app-logic/calendar/invitations";
import { useLocale, useText } from "../text/index.js";
import { AnswerChoices, isAnswer } from "./AnswerChoices.js";
import { InvitationRefusal, type InvitationItemProps } from "./InvitationItem.js";
import { GROUPS } from "./use-invitations.js";
import { whenOf } from "./words.js";
import "./phone-invitation.css";

type PhoneInvitationProps = {
  groups: InvitationGroups;
  compact?: CalendarPanelProps["compact"];
  row: InvitationRow | undefined;
  today: string;
  previous: boolean;
  next: boolean;
  show(row: InvitationRow): void;
  close(): void;
  calendar: { name: string; tone: CalendarTone } | null;
  answer(value: InvitationAnswer): void;
  openLetter(id: string): void;
  retry: InvitationItemProps["onRetry"];
  letGo(id: string): void;
  onKeys: KeyboardEventHandler<HTMLDivElement>;
};

/** A press at the end of the list would leave the keyboard on a turned-off arrow; hand it to the picker. */
function keepOnPicker(
  button: HTMLButtonElement | undefined,
  move: () => void,
  rows: InvitationRow[],
  target: number,
  direction: number,
) {
  const edge = target + direction < 0 || target + direction >= rows.length;
  if (button && edge && button.ownerDocument.activeElement === button) move();
}

type SheetHeadProps = {
  label: string;
  list: boolean;
  open(): void;
  anchor: RefObject<HTMLButtonElement | null>;
  empty: boolean;
  hot: boolean;
  previous: boolean;
  next: boolean;
  step(direction: number, button?: HTMLButtonElement): void;
  close(): void;
  closeRef: RefObject<HTMLButtonElement | null>;
};

/** The picker with its dot, and the step and close controls. Moved out to keep the sheet under the line cap. */
function SheetHead({
  label,
  list,
  open,
  anchor,
  empty,
  hot,
  previous,
  next,
  step,
  close,
  closeRef,
}: SheetHeadProps) {
  const t = useText("invitations");
  return (
    <>
      <i className="cal-invitation-grab" aria-hidden="true" />
      <header className="cal-invitation-head">
        <span className="cal-invitation-picker">
          <Button
            kind="quiet"
            size="s"
            mark="down"
            opens="menu"
            expanded={list}
            ref={anchor}
            disabled={empty}
            onPress={open}
          >
            {label}
          </Button>
          {hot ? <Dot kind="hot" /> : null}
        </span>
        <div className="cal-invitation-nav">
          <Button
            kind="quiet"
            size="s"
            icon="back"
            label={t("previous")}
            disabled={!previous}
            onPress={(event) => step(-1, event.currentTarget)}
          />
          <Button
            kind="quiet"
            size="s"
            icon="fwd"
            label={t("next")}
            disabled={!next}
            onPress={(event) => step(1, event.currentTarget)}
          />
          <Button ref={closeRef} kind="quiet" size="s" icon="x" label={t("close")} onPress={close} />
        </div>
      </header>
    </>
  );
}

export function PhoneInvitation({
  groups,
  compact,
  row,
  today,
  previous,
  next,
  show,
  close,
  calendar,
  answer,
  openLetter,
  retry,
  letGo,
  onKeys,
}: PhoneInvitationProps) {
  const t = useText("invitations");
  const locale = useLocale();
  const [list, setList] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const rows = GROUPS.flatMap((group) => groups[group]);
  /* The last meeting going away closes the picker with it; the keyboard that was in the menu lands on Close. */
  if (list && rows.length === 0) setList(false);
  const take = useReplacementFocus(sheet, () =>
    rows.length === 0 ? (closeRef.current ?? undefined) : undefined,
  );
  const index = row ? rows.indexOf(row) : -1;
  const group = GROUPS.find((key) => row && groups[key].includes(row));
  const posGroup = group === "unsupported" ? undefined : group;
  const label =
    group && row
      ? t("position", {
          group: posGroup ? t(`group.${posGroup}`) : t("title"),
          index: posGroup ? groups[posGroup].indexOf(row) + 1 : index + 1,
          count: posGroup ? groups[posGroup].length : rows.length,
        })
      : t("title");
  const step = (direction: number, button?: HTMLButtonElement) => {
    const target = index + direction;
    const item = rows[target];
    if (!item) return;
    keepOnPicker(button, () => anchor.current?.focus({ preventScroll: true }), rows, target, direction);
    show(item);
  };
  return (
    <div
      ref={sheet}
      role="dialog"
      aria-label={t("title")}
      className="cal-invitation-sheet"
      onKeyDown={onKeys}
      {...take}
    >
      <SidePanel
        label={t("title")}
        head={
          <SheetHead
            label={label}
            list={list}
            open={() => setList(true)}
            anchor={anchor}
            empty={rows.length === 0}
            hot={group === "toAnswer"}
            previous={previous}
            next={next}
            step={step}
            close={close}
            closeRef={closeRef}
          />
        }
      >
        {row ? (
          <InvitationContent {...{ row, today, calendar, answer, openLetter, retry, letGo, compact }} />
        ) : rows.length === 0 ? (
          <CalendarList label={t("empty")} legacy={<Empty label={t("empty")} />} />
        ) : groups.answered.length === rows.length ? (
          <Empty mark={t("mark")} label={t("allAnswered", { count: groups.answered.length })} />
        ) : null}
      </SidePanel>
      <Menu open={list} label={t("title")} anchor={anchor} onClose={() => setList(false)}>
        {GROUPS.map((key) =>
          groups[key].length ? (
            <MenuGroup key={key} title={t(`group.${key}`)}>
              {groups[key].map((item) => {
                // Rows with one name are told apart by who invited.
                const who = list ? item.organizer.trim() : "";
                const strike = item.cancelled ? ` · ${t("cancelled")}` : "";
                return (
                  <MenuItem
                    key={item.recordId}
                    checked={item === row}
                    label={
                      list
                        ? `${item.title} · ${whenOf(item.when, item.day, today, locale, t)}${strike}`
                        : undefined
                    }
                    spokenDescription={who && who !== item.title.trim() ? who : undefined}
                    onPress={() => {
                      setList(false);
                      show(item);
                    }}
                  >
                    {item.title}
                  </MenuItem>
                );
              })}
            </MenuGroup>
          ) : null,
        )}
      </Menu>
    </div>
  );
}

function InvitationContent({
  row,
  today,
  calendar,
  answer,
  openLetter,
  retry,
  letGo,
  compact,
}: Pick<
  PhoneInvitationProps,
  "today" | "calendar" | "answer" | "openLetter" | "retry" | "letGo" | "compact"
> & {
  row: InvitationRow;
}) {
  const t = useText("invitations");
  const event = useText("event");
  const actions = useText("calendar");
  const locale = useLocale();
  // A view-only or letter invitation has no answer buttons, so its heading names the recorded answer.
  const spoken =
    !row.cancelled && (row.viewOnly || row.letter) && isAnswer(row.answer)
      ? `${t("answer.label")} · ${t(`answer.${row.answer}`)}`
      : undefined;
  return (
    <div className="cal-invitation-content">
      <h2 className="cal-invitation-title" aria-description={spoken}>
        {row.title}
      </h2>
      <p className="cal-invitation-detail">{whenOf(row.when, row.day, today, locale, t)}</p>
      {row.organizer || row.place ? (
        <p className="cal-invitation-detail">{[row.organizer, row.place].filter(Boolean).join(" · ")}</p>
      ) : null}
      <div className="cal-invitation-facts">
        {row.cancelled ? <Tag>{t("cancelled")}</Tag> : null}
        {compact?.tags.map(({ text, tone }, index) => (
          <span key={index} className="oh-tag">
            <CalendarSquare tone={tone} />
            {text}
          </span>
        ))}
        {calendar?.name ? (
          <span className="cal-invitation-calendar">
            <CalendarSquare tone={calendar.tone} />
            {/* The move control belongs to the occurrence on screen: a new key remounts it closed,
                and with no move option it leaves the name as plain text. */}
            {compact?.move ? (
              <InvitationCalendar
                key={JSON.stringify([row.calendarId, row.recordId, row.ref.event, row.ref.occurrence])}
                name={calendar.name}
                move={compact.move}
              />
            ) : (
              calendar.name
            )}
          </span>
        ) : null}
      </div>
      {row.waiting !== null ? (
        <p className="cal-invitation-detail" role="status">
          {event(row.replyUnconfirmed ? "replyUnconfirmed" : `waiting.${row.waiting}`)}
        </p>
      ) : null}
      {row.repliesUnsupported ? (
        !row.cancelled &&
        row.refusal !== "invitees_unsupported" && (
          <RefusalLine>{event("fault.repliesUnsupported")}</RefusalLine>
        )
      ) : row.viewOnly ? (
        <RefusalLine>{event(row.connectionStopped ? "refusal.connection" : "refusal.readOnly")}</RefusalLine>
      ) : null}
      {row.letter ? (
        <ActionPanel
          label={t("title")}
          items={[
            {
              id: "letter",
              label: actions("actions.openLetter"),
              kind: "ink",
              onPress: () => openLetter(row.letter!),
            },
          ]}
        />
      ) : row.cancelled || row.viewOnly ? null : (
        <AnswerChoices answer={row.answer} fill onAnswer={answer} propose={compact?.propose} />
      )}
      <InvitationRefusal row={row} onRetry={retry} onLetGo={letGo} />
      {compact?.write ? <ActionPanel label={compact.write.label} items={[compact.write]} /> : null}
    </div>
  );
}

function InvitationCalendar({
  name,
  move,
}: {
  name: string;
  move: NonNullable<NonNullable<PhoneInvitationProps["compact"]>["move"]>;
}) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <Slot ref={anchor} label={move.label} nameValue expanded={open} onPress={() => setOpen(true)}>
        {name}
      </Slot>
      <Menu label={move.label} anchor={anchor} open={open} onClose={() => setOpen(false)}>
        {move.destinations.map(({ id, name }) => (
          <MenuItem
            key={id}
            onPress={() => {
              setOpen(false);
              if (anchor.current) move.pick(id, anchor.current);
            }}
          >
            {name}
          </MenuItem>
        ))}
      </Menu>
    </>
  );
}

import { CalendarList } from "../calendar/patterns.js";
/**
 * THE INVITATIONS, a panel beside the view. The row it stands on is the open event, and
 * the calendar goes to its day. An answer goes through the calendar's writes door and nothing else; once our server has
 * taken it, the next invitation that waits opens. Nothing is kept: every version of the mirror is read again.
 */
import { useEffect, useLayoutEffect, useRef, type KeyboardEvent, type RefObject } from "react";
import { Button, Empty, RefusalLine } from "@ohmail/ui/base";
import { SidePanel } from "@ohmail/ui/calendar";
import { GroupHeading, ListHead } from "@ohmail/ui/mail";
import { pressAndHear, type CalendarAct, type CalendarPort } from "@ohmail/app-logic/calendar";
import { chordMatches } from "@ohmail/app-logic/keys";
import {
  pressAnswer,
  type AnswerOutcome,
  type InvitationAnswer,
  type InvitationRow,
} from "@ohmail/app-logic/calendar/invitations";
import { useFrame, useReport, useSelectionBar } from "../frame/commands.js";
import type { CalendarPanelProps } from "../frame/contract.js";
import { eventRefString } from "../frame/product.js";
import { calendarCommandBlocked } from "../calendar/event-card-keys.js";
import { useLetterWay } from "../calendar/use-event-letters.js";
import { NONE } from "../host/index.js";
import { useText } from "../text/index.js";
import { useResultText } from "../text/use-result-text.js";
import { PhoneInvitation } from "./PhoneInvitation.js";
import { InvitationItem } from "./InvitationItem.js";
import { GROUPS, useInvitations, type Invitations } from "./use-invitations.js";

export function InvitationsPanel(props: CalendarPanelProps) {
  const { host } = useFrame();
  const t = useText("invitations");
  const port = host.wires.calendar;
  useSelectionBar(props.plan.device === "phone");
  if (port === NONE) return <RefusalLine>{t("unreadable")}</RefusalLine>;
  return <PanelOn port={port} {...props} />;
}

function PanelOn({
  port,
  route,
  plan,
  onClose,
  compact,
}: CalendarPanelProps & { readonly port: CalendarPort }) {
  const { commands } = useFrame();
  const t = useText("invitations");
  const found = useInvitations(port);
  const all = found === null ? [] : GROUPS.flatMap((g) => found.groups[g]);
  const openIndex = all.findIndex((r) => eventRefString(r.ref) === route.open);
  const rowsRef = useRef<HTMLDivElement>(null);

  const wayTo = useLetterWay();
  const openLetter = (id: string) => wayTo(id)?.();
  const show = (row: InvitationRow) =>
    row.letter && plan.device !== "phone"
      ? openLetter(row.letter)
      : commands.go({
          place: route.place,
          sub: row.ref.day,
          open: eventRefString(row.ref),
          words: route.words,
        });
  useInitialInvitation(
    plan.device,
    route,
    openIndex,
    found?.groups.toAnswer[0] ?? found?.groups.changed[0] ?? found?.groups.unsupported[0],
  );
  const step = walkSteps(all, openIndex, plan.device === "phone", rowsRef, show);

  const { answer, retry, letGo } = useInvitationActions(port, found, show);
  const head = (
    <ListHead
      title={t("title")}
      hot={(found?.groups.waiting ?? 0) > 0}
      aside={<Button kind="quiet" size="s" icon="x" label={t("close")} onPress={onClose} />}
    />
  );
  if (found === null)
    return (
      <SidePanel label={t("title")} head={head}>
        <RefusalLine>{t("noZone")}</RefusalLine>
      </SidePanel>
    );
  const { groups, today, sources } = found;
  const calendarOf = (id: string) => {
    const c = sources.calendars.find((x) => x.id === id);
    return { name: c?.name ?? "", tone: sources.tones.get(id) ?? null };
  };
  if (plan.device === "phone") {
    const row = all[openIndex];
    return (
      <PhoneInvitation
        groups={groups}
        compact={compact}
        row={row}
        today={today}
        previous={openIndex > 0}
        next={openIndex < all.length - 1}
        show={show}
        close={onClose}
        calendar={row ? calendarOf(row.calendarId) : null}
        answer={(value) => {
          if (row) void answer(row, value);
        }}
        openLetter={openLetter}
        retry={retry}
        letGo={letGo}
        onKeys={keysOf(step, onClose)}
      />
    );
  }
  const clear = groups.answered.length === all.length;
  return (
    <SidePanel label={t("title")} head={head} arrives="slide">
      {all.length === 0 ? (
        <CalendarList>
          <Empty label={t("empty")} />
        </CalendarList>
      ) : clear ? (
        <Empty mark={t("mark")} label={t("allAnswered", { count: groups.answered.length })} />
      ) : null}
      {/* A list's own keys, while the keyboard is in it: no key is heard outside the panel. */}
      <div role="group" ref={rowsRef} onKeyDown={keysOf(step, onClose)}>
        {GROUPS.map((g) =>
          groups[g].length === 0 ? null : (
            <section key={g} aria-label={t(`group.${g}`)}>
              <GroupHeading count={String(groups[g].length)} hot={g === "toAnswer" || g === "changed"}>
                {t(`group.${g}`)}
              </GroupHeading>
              <div role="list">
                {groups[g].map((row) => (
                  <div role="listitem" key={eventRefString(row.ref)}>
                    <InvitationItem
                      row={row}
                      open={eventRefString(row.ref) === route.open}
                      today={today}
                      calendar={calendarOf(row.calendarId)}
                      onOpen={() => show(row)}
                      onClose={() => commands.event(null)}
                      onAnswer={(value) => void answer(row, value)}
                      onRetry={retry}
                      onLetGo={letGo}
                    />
                  </div>
                ))}
              </div>
            </section>
          ),
        )}
      </div>
    </SidePanel>
  );
}

/** Inside the panel, j and k (and the arrows) walk the rows, and Escape closes it. */
function keysOf(step: (by: number) => void, close: () => void) {
  return (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
    /* While an IME is converting, its keys belong to the candidate list, not to the rows. A held Escape acts once. */
    if (calendarCommandBlocked(event.key === "Escape" && event.repeat, event.nativeEvent)) return;
    /* The registry's rule, not exact letters: a capital from caps lock still walks, a shifted arrow belongs to no one. */
    const matches = (chord: string) => chordMatches(chord, event.nativeEvent);
    if (matches("j") || matches("ArrowDown")) step(1);
    else if (matches("k") || matches("ArrowUp")) step(-1);
    else if (event.key === "Escape") close();
    else return;
    event.preventDefault();
  };
}

/** Where a step lands. A focused row has actual neighbours only: past the end is nowhere. Without one, or on the phone, the list clamps to the ends. */
function stepIn(all: readonly InvitationRow[], at: number, clamped: boolean): InvitationRow | undefined {
  return all[clamped ? Math.max(0, Math.min(all.length - 1, at)) : at];
}

/** The keys' walk: ask for the row the step lands on, and on the desktop leave the keyboard on that row. */
function walkSteps(
  all: readonly InvitationRow[],
  openIndex: number,
  phone: boolean,
  rows: RefObject<HTMLDivElement | null>,
  show: (row: InvitationRow) => void,
): (by: number) => void {
  return (by) => {
    /* On the desktop, step from the row the keyboard stands on, not from the open one. */
    const buttons = phone
      ? []
      : Array.from(
          rows.current?.querySelectorAll<HTMLElement>(
            `:scope > section > [role="list"] > [role="listitem"] > [role="button"]`,
          ) ?? [],
        );
    const from = buttons.findIndex((button) => button === button.ownerDocument.activeElement);
    const to = stepIn(all, (from < 0 ? openIndex : from) + by, !phone && from < 0);
    if (!to) return;
    if (!phone && !to.letter) {
      buttons[all.indexOf(to)]?.focus();
    }
    show(to);
  };
}

function useInitialInvitation(
  device: CalendarPanelProps["plan"]["device"],
  route: CalendarPanelProps["route"],
  openIndex: number,
  first: InvitationRow | undefined,
) {
  const { commands } = useFrame();
  /* The last replacement asked for, as route.open with the opening row's ref. null is "asked, no more";
     undefined is "not yet asked", which only a fresh sheet gets. A valid open row resets it to null. */
  const tried = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (device !== "phone") return;
    if (openIndex >= 0) {
      tried.current = null;
      return;
    }
    if (!first) return;
    let key: string | null;
    if (route.open === null) {
      /* A deliberate close stays closed; only a fresh sheet with nothing open moves to the first. */
      if (tried.current !== undefined) return;
      key = null;
    } else {
      /* The open row is gone: move to the next waiting one, once per pair of route and candidate. */
      key = JSON.stringify([route.open, eventRefString(first.ref)]);
      if (tried.current === key) return;
    }
    tried.current = key;
    commands.go(
      { place: route.place, sub: first.ref.day, open: eventRefString(first.ref), words: route.words },
      { replace: true },
    );
  }, [commands, first, openIndex, device, route.place, route.open, route.words]);
}

function useInvitationActions(
  port: CalendarPort,
  found: Invitations | null,
  show: (row: InvitationRow) => void,
) {
  const { commands } = useFrame();
  const t = useResultText(useText("invitations"));
  const e = useResultText(useText("event"));
  const report = useReport();
  /* The newest reading, for what happens after a press has been answered. */
  const latest = useRef<Invitations | null>(found);
  latest.current = found;
  /* The invitations whose answer is out: a second press waits for the first. */
  const out = useRef(new Set<string>());
  /* The panel may be gone (back pressed) while an answer is out; then nothing may navigate. */
  const mounted = useRef(true);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const answer = async (row: InvitationRow, value: InvitationAnswer) => {
    if (out.current.has(row.recordId)) return;
    const was = latest.current?.groups.toAnswer.findIndex((r) => r.recordId === row.recordId) ?? -1;
    out.current.add(row.recordId);
    let outcome: AnswerOutcome;
    try {
      outcome = await pressAnswer(port, row, value);
    } catch {
      report(e.current("refusal.unknown"));
      return;
    } finally {
      out.current.delete(row.recordId);
    }
    if (!outcome.pressed) {
      report(e.current(outcome.say ?? "refusal.gone"));
      return;
    }
    if (outcome.verdict?.kind !== "taken") {
      if (outcome.say !== null) report(e.current(outcome.say));
      return;
    }
    report(t.current(`answer.${value}`));
    if (!mounted.current) return;
    const waiting = (latest.current?.groups.toAnswer ?? []).filter((r) => r.recordId !== row.recordId);
    const next = waiting[Math.max(0, was)] ?? waiting[0];
    if (next) show(next);
    else commands.event(null);
  };
  const word = async (
    act: Extract<CalendarAct, { kind: "calendar_write_retry" | "calendar_write_dismiss" }>,
  ) => {
    const heard = await pressAndHear(port, act);
    if (heard.say !== null) report(e.current(heard.say));
  };

  const retry = async (row: InvitationRow) => {
    const writeId = row.refusedWriteId;
    if (writeId === null) return;
    if (row.refusal !== "answer_unconfirmed") return word({ kind: "calendar_write_retry", writeId });
    if (
      out.current.has(row.recordId) ||
      !latest.current?.groups.answered.some(
        (current) =>
          current.recordId === row.recordId &&
          current.ref.event === row.ref.event &&
          current.ref.occurrence === row.ref.occurrence &&
          !current.viewOnly &&
          current.refusal === "answer_unconfirmed" &&
          current.refusedWriteId === writeId,
      )
    )
      return;
    out.current.add(row.recordId);
    try {
      await word({ kind: "calendar_write_retry", writeId, resendReply: true });
    } finally {
      out.current.delete(row.recordId);
    }
  };
  const letGo = (writeId: string) => void word({ kind: "calendar_write_dismiss", writeId });
  return { answer, retry, letGo };
}

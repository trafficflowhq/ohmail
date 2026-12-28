/**
 * The keys of a month to find a day in: one stop of Tab, on the day that holds the keys (the picked
 * day, else today, else the month's first that can be pressed). The arrows move a day and a week,
 * Home and End to the week's ends, PageUp and PageDown a month, over the days that can be pressed;
 * past the days on screen the keys go on by the head's way on, to the same weekday (an arrow) or the
 * same date (a page); a page from a day of the month beside the head's keys off that day, not the head.
 * Enter and Space press the day.
 */
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { consumeFirstPress, isComposingKey } from "../../base/Overlays/composing-key.js";
import { onTouch } from "../../base/Overlays/overlay-focus.js";
import type { MiniMonthDay, MiniMonthProps } from "./MiniMonth.js";

/** The day Tab stops on. */
const toStop = (grid: HTMLElement | null) => grid?.querySelector<HTMLElement>('[tabindex="0"]');

/** The keys the month lets go: one with a modifier held, or one of a running composition. */
const ignoreKey = (e: KeyboardEvent<HTMLDivElement>) =>
  e.altKey || e.shiftKey || e.ctrlKey || e.metaKey || isComposingKey(e.nativeEvent);

/**
 * Where the keys go past the days on screen: into the month before or after, by its way on, and which of its days
 * they land on: of the days shown that can be pressed, by their place on screen (from 0) and the month they draw.
 */
type Way = {
  to: "before" | "after";
  land: (shown: { day: MiniMonthDay; at: number }[]) => MiniMonthDay | undefined;
  /** For the arrows that leave the last week: the day they left and its stride, carried on past the month's end. */
  carry?: { id: string; stride: number };
  /** Once: the way on is pressed twice, for a page from a day of the month beside the head's. */
  extra?: boolean;
};
const first: Way["land"] = (shown) => shown[0]?.day;
const last: Way["land"] = (shown) => shown[shown.length - 1]?.day;
/** The same weekday: the first of the month or its last. */
const column =
  (col: number, end: Way["land"]): Way["land"] =>
  (shown) =>
    end(shown.filter((s) => s.at % 7 === col)) ?? end(shown);
/** The same date, else the next that can be pressed, else the month's last (a month shorter than the 31st). */
const date =
  (n: number): Way["land"] =>
  (shown) =>
    shown.find((s) => Number(s.day.number) >= n)?.day ?? last(shown);
/** Where a page lands: the day's own date, else the month's first. */
const landOf = (day: MiniMonthDay | undefined): Way["land"] => {
  const n = Number(day?.number);
  return Number.isNaN(n) ? first : date(n);
};
/** The days shown that can be pressed, with their place on screen — what a way's land reads. */
const shownOf = (days: MiniMonthDay[], rests: (d: MiniMonthDay | undefined) => boolean) =>
  days.flatMap((day, at) => (!day.outside && rests(day) ? [{ day, at }] : []));
/** How a page from the day at `at` goes: "here" when it pages toward the month on screen (land on it at
 * once), "two" when away from it (the way on pressed twice), "one" for a day of the month shown. */
const pageKind = (days: MiniMonthDay[], at: number, to: "before" | "after"): "here" | "two" | "one" => {
  if (!days[at]?.outside) return "one";
  const lead = days.findIndex((d) => !d.outside);
  return to === (lead > at ? "after" : "before") ? "here" : "two";
};
/** The day the keys rest on: the held one, else the picked, else today, else the month's first that can be pressed. */
const stopOf = (days: MiniMonthDay[], held: string | null, rests: (d: MiniMonthDay | undefined) => boolean) =>
  (
    days.find((d) => d.id === held && rests(d)) ??
    days.find((d) => d.picked && rests(d)) ??
    days.find((d) => d.today && rests(d)) ??
    days.find((d) => !d.outside && rests(d)) ??
    days.find(rests)
  )?.id;
/** Once the way on drew its month: the day the keys left, its stride on from its new place; else the way's land. */
const settle = (
  b: Way,
  days: MiniMonthDay[],
  rests: (d: MiniMonthDay | undefined) => boolean,
  moveTo: (id: string) => void,
) => {
  const shown = shownOf(days, rests);
  const carry = b.carry;
  const from = carry ? days.findIndex((d) => d.id === carry.id) : -1;
  if (carry && from >= 0 && rests(days[from])) {
    for (let i = from + carry.stride; i >= 0 && i < days.length; i += carry.stride)
      if (rests(days[i])) {
        moveTo(days[i]!.id);
        return;
      }
  }
  const to = b.land(shown) ?? days.find(rests);
  if (to) moveTo(to.id);
};

/** The month's keys left for the typing beside it: a real control outside the grid holds the focus. */
const typedOutside = (el: HTMLDivElement | null) => {
  const active = el?.ownerDocument.activeElement;
  return !!el && !!active && active !== el.ownerDocument.body && !el.contains(active);
};

export function useDayKeys(
  days: MiniMonthDay[],
  size: MiniMonthProps["size"],
  takesKeys: boolean | undefined,
  onDayPress: MiniMonthProps["onDayPress"],
) {
  /* A day the keys can rest on: one that can be pressed, and is shown (a small month hides the months beside it). */
  const hidesOutside = size === "widget" || size === "year" || size === "picker";
  const rests = (d: MiniMonthDay | undefined) => !!d && !d.disabled && !(hidesOutside && d.outside);
  const [held, setHeld] = useState<string | null>(null);
  const grid = useRef<HTMLDivElement | null>(null);
  const before = useRef<HTMLButtonElement | null>(null);
  const after = useRef<HTMLButtonElement | null>(null);
  /** Counts the grid's own moves: the keys follow the stop after one, never when the app redraws it. */
  const [moved, setMoved] = useState(0);
  /** A way on pressed by the keys, and the first day on screen when it was. */
  const beyond = useRef<(Way & { from: string }) | null>(null);
  const firstId = days[0]?.id;
  const stopId = stopOf(days, held, rests);
  const pickId = days.find((d) => d.picked && rests(d))?.id;
  const seenPick = useRef(pickId);
  /* A new pick while the keys were left for the page: let the new day take the stop, no focus moved. */
  useEffect(() => {
    const was = seenPick.current;
    seenPick.current = pickId;
    if (was === pickId || !pickId || beyond.current) return;
    const el = grid.current;
    if (el && el.contains(el.ownerDocument.activeElement)) return;
    setHeld(null);
  }, [pickId]);

  function moveTo(id: string) {
    setHeld(id);
    setMoved((n) => n + 1);
  }
  const go = (way: Way) => {
    const control = way.to === "before" ? before.current : after.current;
    if (!control || control.disabled || !firstId) return;
    beyond.current = { ...way, from: firstId };
    control.click();
  };
  /* A page keys off the day under the keys, not off the head: toward the head's month it lands on the
     month shown at once, away from it the way on is pressed for two months in a row. */
  const page = (to: "before" | "after") => {
    const control = to === "before" ? before.current : after.current;
    if (!control || control.disabled || !firstId) return;
    const at = days.findIndex((d) => d.id === stopId);
    const kind = pageKind(days, at, to);
    const land = landOf(days[at]);
    const hit = kind === "here" ? (land(shownOf(days, rests)) ?? days.find(rests)) : undefined;
    if (hit) moveTo(hit.id);
    else go({ to, land, extra: kind === "two" });
  };
  /* Once the way on drew its month: settle on the day it lands, or press the way on once more. */
  useEffect(() => {
    const b = beyond.current;
    if (!b || b.from === firstId) return;
    beyond.current = null;
    if (typedOutside(grid.current)) return;
    if (b.extra) {
      const control = b.to === "before" ? before.current : after.current;
      if (control && !control.disabled) {
        go({ to: b.to, land: b.land });
        return;
      }
    }
    settle(b, days, rests, moveTo);
  });
  useEffect(() => {
    if (moved) toStop(grid.current)?.focus();
  }, [moved]);
  /* As it is drawn, once: a picker that opens with the keys on its day — unless the keys are already
     in a field of this same dialog, which is the date field beside the month. */
  const takes = useRef(takesKeys);
  useEffect(() => {
    if (!takes.current) return;
    const el = grid.current;
    if (!el || onTouch(el)) return;
    const active = el.ownerDocument.activeElement;
    const typed =
      active instanceof HTMLElement &&
      active.matches("input, textarea, [contenteditable=true]") &&
      el.closest('[role="dialog"]')?.contains(active);
    if (typed) return;
    toStop(el)?.focus({ preventScroll: true });
  }, []);

  /* From `from` by `by` until a day the keys can rest on; past the days on screen, the month beside. */
  const walk = (from: number, by: number, past?: Way) => {
    for (let i = from; i >= 0 && i < days.length; i += by) if (rests(days[i])) return moveTo(days[i]!.id);
    if (past) go(past);
  };
  const keys = (e: KeyboardEvent<HTMLDivElement>) => {
    const at = days.findIndex((d) => d.id === stopId);
    const row = at - (at % 7);
    const press = e.key === "Enter" || e.key === " ";
    const moves: Partial<Record<string, () => void>> = {
      ArrowLeft: () => walk(at - 1, -1, { to: "before", land: last, carry: { id: stopId!, stride: -1 } }),
      ArrowRight: () => walk(at + 1, 1, { to: "after", land: first, carry: { id: stopId!, stride: 1 } }),
      ArrowUp: () =>
        walk(at - 7, -7, { to: "before", land: column(at % 7, last), carry: { id: stopId!, stride: -7 } }),
      ArrowDown: () =>
        walk(at + 7, 7, { to: "after", land: column(at % 7, first), carry: { id: stopId!, stride: 7 } }),
      Home: () => walk(row, 1),
      End: () => walk(Math.min(row + 6, days.length - 1), -1),
      PageUp: before.current ? () => page("before") : undefined,
      PageDown: after.current ? () => page("after") : undefined,
    };
    const move = moves[e.key];
    if (at < 0 || ignoreKey(e) || (!move && !press)) return;
    if (press && !consumeFirstPress(e)) return;
    e.preventDefault();
    e.stopPropagation();
    beyond.current = null;
    if (press) {
      if (stopId) onDayPress?.(stopId);
    } else move?.();
  };
  return { grid, before, after, stopId, hold: setHeld, keys };
}

/**
 * The conversation's squares: beside the letters, or along the head on a phone. A press lands on that letter. A
 * conversation longer than the room stands a run of its squares around the one the reader is on, each edge that
 * hides more saying how many; nothing is cut. The room is the studio's share of the column's height beside the
 * letters (the tokens' upright squares), handed to the capsule so the run stands inside it, or the bar's slots on a
 * phone (the tokens' row of squares).
 */
import type { EngineMessage } from "@ohmail/wire";
import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { graphemesOf } from "@ohmail/ui/base";
import { ReadSquares, type SquaresRun } from "@ohmail/ui/mail";
import { squaresWindow, SQUARES_TAPER } from "@ohmail/ui/squares-window";
import { drawsNoWords, squareKindsOf, squareStamp, type ThreadWalk } from "@ohmail/app-logic/reader";
import { nameOf } from "./conversation-people.js";
import { useDayClock } from "@ohmail/app-logic/session/day-clock";
import { useLocale, useText, useTimeZone } from "../text/index.js";

/** Where the grapheme that holds this place begins, so that a cut never parts an accent or an emoji. */
function startOfGraphemeAt(text: string, at: number): number {
  let start = 0;
  for (const { index } of graphemesOf(text.slice(0, at + 64))) {
    if (index > at) break;
    start = index;
  }
  return start;
}

/** The tip's preview: the snippet's first 64 units, kept to the last whole word the cut allows. */
function previewOf(snippet: string | undefined): string {
  const text = (snippet ?? "")
    .split(/\s+/u)
    .filter((word) => !drawsNoWords(word))
    .join(" ");
  if (text.length <= 64) return text;
  const space = text.lastIndexOf(" ", 64);
  const cut = space >= 0 ? space : startOfGraphemeAt(text, 64);
  return `${text.slice(0, cut)}…`;
}

/** One square's tip. Stamping happens here, so only a tip that is drawn formats its letter's time. */
function LetterTip({
  message,
  sender,
  now,
  zone,
  locale,
  words,
}: {
  message: EngineMessage;
  sender: string;
  now: Date;
  zone: string;
  locale: string;
  words: Parameters<typeof squareStamp>[4];
}) {
  const when = squareStamp(message, now, zone, locale, words);
  const line = previewOf(message.snippet);
  return (
    <>
      <span className="oh-square-tip-head">
        <b className="oh-text oh-display oh-square-tip-from">{sender}</b>
        {when ? <time className="oh-square-tip-time">{when}</time> : null}
      </span>
      {line ? <span>{line}</span> : null}
    </>
  );
}

interface Fit {
  readonly room: number;
  readonly pitch: number;
  readonly count: number;
  readonly fixedSlots?: boolean;
}

/** The room the squares have, read off the tokens and the column; null where nothing is laid out. */
function useFit(
  axis: "column" | "head",
  column: HTMLElement | null,
  head: RefObject<HTMLSpanElement | null> | undefined,
): Fit | null | undefined {
  const [fit, setFit] = useState<Fit | null>();
  useLayoutEffect(() => {
    const capsule = head?.current;
    const line = capsule?.parentElement;
    const box = line ?? column;
    const win = box?.ownerDocument.defaultView;
    if (!box || !win) return;
    const top =
      axis === "head" && !capsule ? column?.closest(".oh-sheet")?.querySelector(".oh-sheet-top") : null;
    const back = top?.querySelector(".oh-sheet-back");
    const title = top?.querySelector(".oh-sheet-title");
    const read = (): void => {
      const cs = win.getComputedStyle(box.ownerDocument.documentElement);
      const px = (name: string): number => parseFloat(cs.getPropertyValue(name));
      /* The column's room is the studio's (`sqLayout`): the column's height less the capsule's own padding, on a
         desktop at most a little over half of it, and never less than five squares and a count. The capsule is
         handed that room, so the run fitted to it stands inside it. */
      const pitchY = px("--sq-y") + px("--sq-y-gap");
      const countY = px("--sq-more-y");
      const target = px("--oh-square-target");
      const headPitch = target || px("--sq-head-size") + px("--sq-head-gap");
      const headCount = px("--sq-head-more");
      const tall = box.clientHeight;
      const desktop = box.ownerDocument.documentElement.dataset.device === "desktop";
      const available =
        (top?.clientWidth ?? 0) -
        (back?.clientWidth ?? 0) -
        2 * px("--sq-head-pad") -
        px("--s3") -
        4 * px("--s2");
      // A visible title can already have zero width. Reserve one tap target before fitting the run.
      const titled = title?.getClientRects().length;
      const next: Fit =
        capsule && line
          ? fitInHeading(win.getComputedStyle(capsule), line.clientWidth)
          : axis === "column"
            ? {
                room: Math.max(
                  5 * pitchY + countY,
                  Math.min(tall - 2 * (px("--s2") || 0) - 4, desktop ? tall * 0.56 : tall),
                ),
                pitch: pitchY,
                count: countY,
              }
            : {
                room: titled
                  ? Math.max(
                      headPitch + 2 * headCount,
                      Math.min(available - headPitch, 3 * headPitch + 2 * headCount),
                    )
                  : available,
                fixedSlots: Boolean(target),
                pitch: headPitch,
                count: headCount,
              };
      const ok = next.room > 0 && next.pitch > 0 && next.count >= 0;
      setFit((was) =>
        !ok
          ? null
          : was && was.room === next.room && was.pitch === next.pitch && was.count === next.count
            ? was
            : next,
      );
    };
    read();
    win.addEventListener("resize", read);
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(read);
    ro?.observe(box);
    if (top) ro?.observe(top);
    if (back) ro?.observe(back);
    if (title) ro?.observe(title);
    return () => {
      win.removeEventListener("resize", read);
      ro?.disconnect();
    };
  }, [axis, column, head]);
  return fit;
}

function fitInHeading(styles: CSSStyleDeclaration, width: number): Fit {
  const px = (name: string): number => parseFloat(styles.getPropertyValue(name));
  return {
    room: Math.min(px("--sq-head-max-w"), width - px("padding-left") - px("padding-right")),
    pitch: px("--sq-head-size") + px("--sq-head-gap"),
    count: px("--sq-head-more"),
  };
}

// Each visible mark takes a whole tap target, even when the face tapers toward a count.
function phoneWindow(n: number, at: number, { room, pitch, count }: Fit) {
  const slots = (ends: number) => Math.max(1, Math.floor((room - ends * count) / pitch));
  const middle = slots(2);
  const edge = slots(1);
  let from = Math.max(0, at - Math.floor(middle / 2));
  let to = from + middle;
  if (from === 0) to = edge;
  else if (to >= n) {
    from = n - edge;
    to = n;
  }
  const scale = Array<number>(n).fill(0);
  scale.fill(1, from, to);
  const depth = Math.min(SQUARES_TAPER.length, Math.floor((to - from - 1) / 2));
  for (let i = 0; i < depth; i++) {
    if (from > 0) scale[from + i] = SQUARES_TAPER[i]!;
    if (to < n) scale[to - i - 1] = SQUARES_TAPER[i]!;
  }
  return { from, to, scale };
}

// A single letter opens at full width. Keep new replies in the heading during
// this visit so adding a gutter cannot move the letter under the reader.
export function useSquaresPlace(phone: boolean, narrow: boolean, threaded: boolean | undefined) {
  const [openedAlone, setOpenedAlone] = useState<boolean>();
  if (openedAlone === undefined && threaded !== undefined) setOpenedAlone(!threaded);
  return phone ? "top" : narrow || openedAlone ? "heading" : "column";
}

export function Squares({
  messages,
  walk,
  place,
  column,
  waitForFit = true,
  enterOnGrowth = false,
}: {
  messages: readonly EngineMessage[];
  walk: ThreadWalk;
  place: "column" | "top" | "heading";
  /** The column the squares stand beside: their room. */
  column: HTMLElement | null;
  waitForFit?: boolean;
  enterOnGrowth?: boolean;
}) {
  const t = useText("reader");
  const tm = useText("message");
  const locale = useLocale();
  const zone = useTimeZone();
  const now = useDayClock(null, zone);
  const [keyboard, setKeyboard] = useState<{ here: string | undefined; at: string } | null>(null);
  const kinds = useMemo(() => squareKindsOf(messages), [messages]);
  const unread = kinds.filter((k) => k === "unseen").length;
  const axis = place === "column" ? "column" : "head";
  const fitToHead = place === "heading";
  const capsule = useRef<HTMLSpanElement>(null);
  const fit = useFit(axis, column, fitToHead ? capsule : undefined);
  const n = kinds.length;
  const alone = enterOnGrowth && n < 2;
  const [entry, setEntry] = useState<"rest" | "alone" | "entering">("rest");
  // Opening an existing thread shows its squares at once.
  if (alone && entry !== "alone") setEntry("alone");
  if (!alone && entry === "alone") setEntry("entering");
  const current = walk.here >= 0 ? walk.here : n - 1;
  const currentId = messages[current]?.id;
  // The stop stands on the letter it was placed on; the first change of that letter retires it.
  const focusedIndex =
    keyboard && keyboard.here === currentId
      ? messages.findIndex((message) => message.id === keyboard.at)
      : -1;
  if (keyboard && focusedIndex < 0) setKeyboard(null);
  const focus = focusedIndex >= 0 ? focusedIndex : undefined;
  const labels = useMemo(() => {
    const words = {
      today: (time: string) => tm("markToday", { time }),
      yesterday: (time: string) => tm("markYesterday", { time }),
    };
    return messages.map((message, index) => {
      const own = kinds[index] === "own";
      const sender = own ? tm("markYou") : nameOf(message);
      const position = { position: index + 1, count: messages.length };
      const name = own
        ? tm("markMine", position)
        : tm(message.unread ? "markFromUnread" : "markFromRead", { ...position, sender });
      return {
        name,
        tip: (
          <LetterTip message={message} sender={sender} now={now} zone={zone} locale={locale} words={words} />
        ),
      };
    });
  }, [messages, kinds, locale, zone, tm, now]);
  const run: SquaresRun | undefined = useMemo(() => {
    if (!fit || n * fit.pitch <= fit.room) return undefined;
    const w = fit.fixedSlots
      ? phoneWindow(n, focus ?? current, fit)
      : squaresWindow({ n, current, focus, room: fit.room, pitch: fit.pitch, count: fit.count });
    return {
      from: w.from,
      to: w.to,
      scale: w.scale,
      room: fit.room,
      ...(axis === "column" ? { column: { pitch: fit.pitch, count: fit.count } } : { pitch: fit.pitch }),
    };
  }, [fit, n, current, focus, axis]);
  // The sheet already reserves the column gutter.
  if (alone && axis === "column") return null;
  // Mount the run at its measured size so its transitions only animate subsequent changes.
  if (waitForFit && !alone && !fitToHead && fit === undefined) return null;
  return (
    <ReadSquares
      ref={fitToHead ? capsule : undefined}
      className={entry === "entering" ? "rd-squares-enter" : undefined}
      reservePair={alone}
      squares={alone ? [] : kinds}
      ids={messages.map((message) => message.id)}
      here={!alone && walk.here >= 0 ? walk.here : undefined}
      axis={axis}
      label={t("squares", { count: messages.length, unread })}
      run={run}
      touchWalk={run !== undefined}
      names={labels.map(({ name }) => name)}
      tips={labels.map(({ tip }) => tip)}
      onFocusSquare={(at) => {
        const id = messages[at]?.id;
        if (id) setKeyboard({ here: currentId, at: id });
      }}
      onJump={(i) => {
        walk.jump(i);
      }}
    />
  );
}

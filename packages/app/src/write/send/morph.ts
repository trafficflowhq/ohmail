/**
 * THE TEXT BECOMES THE MESSAGE. At the press on Send the composer's text is the message at the end of the thread in
 * the first frame, and it has not moved: the message is drawn in its place and starts where the composer's text
 * stood (a transform back to the old place, then home), while its sheet goes from the composer's shape to the
 * message's (a clip). A copy of the composer's own chrome (its people, marks, signature line and foot) rides over the
 * message with a window where the text is and fades out, while the message's head fades in. The messages above
 * travel the distance the thread gives way by, on the same curve. With motion reduced nothing moves: the message is
 * there in the first frame.
 */
import { motionEase, motionMs } from "@ohmail/ui/base";

const CHROME_MS = 200;
const HEAD_MS = 220;
const HEAD_DELAY_MS = 90;
/** A capture older than this was for a press that sent nothing. */
const FRESH_MS = 1200;

interface Box {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

interface Capture {
  readonly lane: string;
  readonly at: number;
  /** The composer's sheet and its text's first line, in the page's coordinates. */
  readonly sheet: Box;
  readonly text: { readonly left: number; readonly top: number; readonly bottom: number };
  /** Where the last message above stood. */
  readonly above: number | null;
  readonly ghost: HTMLElement;
}

let held: Capture | null = null;

const boxOf = (r: DOMRect): Box => ({ left: r.left, top: r.top, width: r.width, height: r.height });

function reduced(doc: Document): boolean {
  return (
    doc.documentElement.dataset.rm === "1" ||
    doc.defaultView?.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true
  );
}

/** At the press, before anything is sent: where the composer and its text stand, and a copy of its chrome. */
export function captureMorph(lane: string, composer: HTMLElement | null): void {
  held = null;
  const text = composer?.querySelector<HTMLElement>(".oh-composer-text");
  const port = composer?.querySelector<HTMLElement>(".oh-composer-scroll");
  if (!composer || !text || !port || reduced(composer.ownerDocument)) return;
  const sheet = composer.getBoundingClientRect();
  const shown = port.getBoundingClientRect();
  const words = text.getBoundingClientRect();
  if (sheet.width === 0 || sheet.height === 0) return;
  const ghost = composer.cloneNode(true) as HTMLElement;
  ghost.removeAttribute("id");
  ghost.setAttribute("aria-hidden", "true");
  ghost.inert = true;
  ghost.dataset.ghost = "";
  ghost.removeAttribute("data-arrives");
  for (const el of ghost.querySelectorAll("[id]")) el.removeAttribute("id");
  for (const el of ghost.querySelectorAll("[contenteditable]")) el.removeAttribute("contenteditable");
  /* The copy keeps the composer's measure wherever it stands: its text room is written on it. */
  const copyPort = ghost.querySelector<HTMLElement>(".oh-composer-scroll");
  if (copyPort) {
    copyPort.style.blockSize = `${shown.height}px`;
    copyPort.style.minBlockSize = `${shown.height}px`;
    copyPort.style.maxBlockSize = `${shown.height}px`;
    copyPort.style.visibility = "hidden";
  }
  const run = composer.closest(".oh-sheet")?.querySelector(".oh-sheet-run");
  const last = run
    ? [...run.querySelectorAll<HTMLElement>(":scope > .rd-letter:not(.write-out)")].at(-1)
    : undefined;
  held = {
    lane,
    at: Date.now(),
    sheet: boxOf(sheet),
    /* The text's own start, wherever it is scrolled inside its room; its window ends with the room or the text. */
    text: { left: words.left, top: words.top, bottom: Math.min(shown.bottom, words.bottom) },
    above: last ? last.getBoundingClientRect().top : null,
    ghost,
  };
}

/** The message stands in the thread: play it from where the composer's text stood. True when it played. */
export function playMorph(lane: string, card: HTMLElement | null): boolean {
  const from = held;
  held = null;
  const body = card?.querySelector<HTMLElement>("[data-outgoing-text]");
  if (!card || !body || from === null || from.lane !== lane || Date.now() - from.at > FRESH_MS) return false;
  if (typeof card.animate !== "function" || reduced(card.ownerDocument)) return false;
  const view = card.ownerDocument.defaultView;
  const here = card.getBoundingClientRect();
  const words = body.getBoundingClientRect();
  const limit = (view?.innerHeight ?? 900) * 0.6;
  const dx = from.text.left - words.left;
  const dy = Math.max(-limit, Math.min(limit, from.text.top - words.top));
  /* The composer's sheet in the message's own measure at the start: an inset under zero reaches past its edge. */
  const top = from.sheet.top - (here.top + dy);
  const left = from.sheet.left - (here.left + dx);
  const bottom = here.top + dy + here.height - (from.sheet.top + from.sheet.height);
  const right = here.left + dx + here.width - (from.sheet.left + from.sheet.width);
  const px = (n: number): string => `${Math.round(n * 10) / 10}px`;
  const radius = view?.getComputedStyle(card).borderTopLeftRadius || "0px";
  const ghost = from.ghost;
  Object.assign(ghost.style, {
    position: "absolute",
    left: px(left),
    top: px(top),
    width: px(from.sheet.width),
    height: px(from.sheet.height),
    margin: "0",
    boxSizing: "border-box",
    overflow: "hidden",
    pointerEvents: "none",
  });
  /* The copy is solid over and under the text's window, as the composer was, and open where the text stands. */
  const sheetTone = view?.getComputedStyle(card).backgroundColor ?? "transparent";
  ghost.style.background = `linear-gradient(${sheetTone}, ${sheetTone}) top / 100% ${px(from.text.top - from.sheet.top)} no-repeat, linear-gradient(${sheetTone}, ${sheetTone}) bottom / 100% ${px(from.sheet.top + from.sheet.height - from.text.bottom)} no-repeat`;
  ghost.style.boxShadow = "none";
  card.dataset.morphing = "";
  card.prepend(ghost);
  const done = (): void => {
    delete card.dataset.morphing;
    ghost.remove();
  };
  const timing = { duration: motionMs(card, "--d-send-morph"), easing: motionEase(card, "--e-move") };
  const move = card.animate(
    [
      {
        transform: `translate(${px(dx)}, ${px(dy)})`,
        clipPath: `inset(${[top, right, bottom, left].map(px).join(" ")} round ${radius})`,
      },
      { transform: "translate(0, 0)", clipPath: `inset(0px 0px 0px 0px round ${radius})` },
    ],
    timing,
  );
  move.onfinish = done;
  move.oncancel = done;
  ghost.animate([{ opacity: 1 }, { opacity: 0 }], { duration: CHROME_MS, easing: "ease", fill: "forwards" });
  for (const head of card.querySelectorAll<HTMLElement>(".oh-messagehead")) {
    head.animate([{ opacity: 0 }, { opacity: 1 }], {
      duration: HEAD_MS,
      delay: HEAD_DELAY_MS,
      easing: "ease",
      fill: "backwards",
    });
  }
  /* The thread gives way: the messages above travel from where they stood. */
  const letters = [
    ...(card.closest(".oh-sheet-run")?.querySelectorAll<HTMLElement>(":scope > .rd-letter:not(.write-out)") ??
      []),
  ];
  const last = letters.at(-1);
  const gap = last && from.above !== null ? from.above - last.getBoundingClientRect().top : 0;
  if (Math.abs(gap) > 0.5 && Math.abs(gap) < (view?.innerHeight ?? 900)) {
    for (const letter of letters) {
      letter.animate([{ transform: `translateY(${px(gap)})` }, { transform: "translateY(0)" }], timing);
    }
  }
  return true;
}

/** Undo measures the selected letter before the send machine restores its composer. */
let returning: { box: Box; at: number } | null = null;

export function captureComposeUndo(card: HTMLElement | null): void {
  returning = card ? { box: boxOf(card.getBoundingClientRect()), at: Date.now() } : null;
}

export function playComposeUndo(composer: HTMLElement | null, phone: boolean): void {
  const from = returning;
  returning = null;
  if (!from || !composer || Date.now() - from.at > FRESH_MS || !composer.animate) return;
  if (phone || reduced(composer.ownerDocument)) {
    fadeCompose(composer);
    return;
  }
  const to = composer.getBoundingClientRect();
  if (!to.width || !to.height) return;
  const dx = from.box.left - to.left;
  const dy = from.box.top - to.top;
  composer.animate(
    [
      {
        transformOrigin: "top left",
        transform: `translate(${dx}px, ${dy}px) scale(${from.box.width / to.width}, ${from.box.height / to.height})`,
      },
      { transformOrigin: "top left", transform: "none" },
    ],
    { duration: motionMs(composer, "--d-send-morph"), easing: motionEase(composer, "--e-move") },
  );
}

export function fadeCompose(sheet: HTMLElement | null): void {
  sheet?.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: CHROME_MS, easing: "ease" });
}

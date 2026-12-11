/** Return the composer to the pressed letter’s place on Undo. */
import { motionEase, motionMs } from "@ohmail/ui/base";

const CHROME_MS = 200;
/** An older capture no longer describes the composer returning now. */
const FRESH_MS = 1200;

interface Box {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

const boxOf = (r: DOMRect): Box => ({ left: r.left, top: r.top, width: r.width, height: r.height });

function reduced(doc: Document): boolean {
  return (
    doc.documentElement.dataset.rm === "1" ||
    doc.defaultView?.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true
  );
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

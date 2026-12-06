/**
 * THE MARKER'S MESSAGE: the one the stream's marker stands on, drawn as the design draws it. It is a picture only: the
 * panel, the list's highlight, the keys and the read rule keep the stream's own reading line (`stream-scroll-core.ts`).
 *
 * The marker's line stands an eighth of the way down the column at the stream's start, a third of the way down once
 * the stream is scrolled by a third of its height, and slides towards the foot over the last screen, so the first and
 * the last message can each wear it. The marker stands on the last message whose top is at or above that line. A
 * press, an open or a landing puts it on the panel's message, and it stays there until a hand moves the stream on by
 * more than a step.
 */
import { useEffect, useRef, useState } from "react";

/** How far a hand moves the stream before a pinned marker follows the line again, in px. */
const LET_GO_PX = 24;
/** A change of the panel's message this soon after a hand moved the stream is the hand's, in ms. */
const HAND_MS = 400;

/** The marker's line, in px below the scrollport's top. */
export function markerLineOf(port: {
  scrollTop: number;
  clientHeight: number;
  scrollHeight: number;
}): number {
  const height = port.clientHeight;
  const top = Math.max(0, port.scrollTop);
  const left = Math.max(0, port.scrollHeight - height) - top;
  const down = Math.min(1, top / (height / 3));
  const end = left < height ? 1 - Math.max(0, left) / height : 0;
  return height * (0.12 + 0.21 * down + 0.57 * end);
}

function atLine(port: HTMLElement): string | null {
  if (!(port.clientHeight > 0)) return null;
  const line = markerLineOf(port);
  const top = port.getBoundingClientRect().top;
  let hit: string | null = null;
  for (const card of port.querySelectorAll<HTMLElement>("[data-stream-item]")) {
    if (card.getBoundingClientRect().top - top <= line) hit = card.dataset.streamItem ?? hit;
    else if (hit !== null) break;
  }
  return hit;
}

/** The message the marker stands on: `panel` where nothing can be measured. */
export function useStreamMarker(port: HTMLElement | null, panel: string | null): string | null {
  const [lined, setLined] = useState<string | null>(null);
  const [pin, setPin] = useState<{ id: string; at: number } | null>(null);
  const hand = useRef(-Infinity);
  const committedPanel = useRef<string | null>(null);
  const pinRef = useRef(pin);
  pinRef.current = pin;

  const choosing =
    panel !== null &&
    port !== null &&
    panel !== committedPanel.current &&
    performance.now() - hand.current >= HAND_MS;
  useEffect(() => {
    committedPanel.current = panel;
    if (panel === null || port === null) return;
    if (performance.now() - hand.current < HAND_MS) return;
    setPin({ id: panel, at: port.scrollTop });
  }, [panel, port]);

  useEffect(() => {
    if (!port) return undefined;
    const win = port.ownerDocument.defaultView;
    if (!win) return undefined;
    let frame = 0;
    const measure = (): void => {
      frame = 0;
      const held = pinRef.current;
      const byHandNow = performance.now() - hand.current < HAND_MS;
      /* The stream's own moves (a landing, its anchoring) carry the pin along; a hand's lets it go past a step. */
      if (held && !byHandNow) held.at = port.scrollTop;
      else if (held && Math.abs(port.scrollTop - held.at) > LET_GO_PX) setPin(null);
      setLined(atLine(port));
    };
    const onScroll = (): void => {
      if (!frame) frame = win.requestAnimationFrame(measure);
    };
    const byHand = (): void => {
      hand.current = performance.now();
    };
    /* A press on the scroller itself is its scrollbar's; a press on a message is no move. */
    const onBar = (event: PointerEvent): void => {
      if (event.target === port) byHand();
    };
    const keys = (event: KeyboardEvent): void => {
      if (/^(Arrow(Up|Down)|Page(Up|Down)|Home|End| )$/.test(event.key)) byHand();
    };
    port.addEventListener("scroll", onScroll, { passive: true });
    port.addEventListener("wheel", byHand, { passive: true });
    port.addEventListener("touchmove", byHand, { passive: true });
    port.addEventListener("pointerdown", onBar);
    port.addEventListener("keydown", keys);
    measure();
    return () => {
      if (frame) win.cancelAnimationFrame(frame);
      port.removeEventListener("scroll", onScroll);
      port.removeEventListener("wheel", byHand);
      port.removeEventListener("touchmove", byHand);
      port.removeEventListener("pointerdown", onBar);
      port.removeEventListener("keydown", keys);
    };
  }, [port]);

  // The selection and its marker change in the same paint. The effect records the scroll
  // position for the next hand gesture.
  return choosing ? panel : (pin?.id ?? lined ?? panel);
}

import { useLayoutEffect, useRef, useState } from "react";
import type { ThreadWalkChannel } from "@ohmail/app-logic/reading/thread-walk-channel";
import { scrollProgrammatically } from "@ohmail/app-logic/session/programmatic-scroll";
import { useFrame, useReaderPosition, useResumingReader } from "../frame/commands.js";
import type { Route } from "../frame/contract.js";
import { fragmentOf } from "../frame/route.js";

/** Remember just the last reader's position for this frame and restore it before measuring the thread. */
export function useReadingPosition(
  route: Route,
  scroller: HTMLElement | null,
  walk?: ThreadWalkChannel,
): boolean {
  const memory = useReaderPosition();
  const { host } = useFrame();
  const offered = host.capabilities.products === "both";
  const address = fragmentOf(route);
  const [resume] = useState(useResumingReader());
  const applied = useRef(false);
  useLayoutEffect(() => {
    if (!scroller || applied.current || resume?.address !== address) return;
    if (resume.filterScope === undefined) {
      if (offered) scrollProgrammatically(scroller, resume.top);
      applied.current = true;
      return;
    }
    // The letter's body can arrive after its sheet. Stop as soon as the offset fits or the person moves.
    const stop = () => {
      applied.current = true;
      observer?.disconnect();
      for (const event of gestures) scroller.removeEventListener(event, stop);
    };
    const restore = () => {
      scrollProgrammatically(scroller, resume.top);
      if (Math.abs(scroller.scrollTop - resume.top) < 1) stop();
    };
    const gestures = ["wheel", "touchstart", "pointerdown", "keydown"];
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(restore);
    if (scroller.lastElementChild) observer?.observe(scroller.lastElementChild);
    for (const event of gestures) scroller.addEventListener(event, stop, { passive: true });
    restore();
    return stop;
  }, [address, offered, resume, scroller]);
  useLayoutEffect(() => {
    if (!scroller || (!offered && resume?.filterScope === undefined)) return;
    const remember = () => {
      memory.current = {
        address,
        top: scroller.scrollTop,
        square: walk?.get()?.here ?? null,
      };
    };
    remember();
    scroller.addEventListener("scroll", remember, { passive: true });
    const stop = walk?.subscribe(remember);
    return () => {
      stop?.();
      scroller.removeEventListener("scroll", remember);
    };
  }, [address, memory, offered, resume, scroller, walk]);
  return resume !== null;
}

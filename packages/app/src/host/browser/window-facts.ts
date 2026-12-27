/**
 * THE BROWSER'S WINDOW, AS A SIGNAL: what a browser shell hands the frame as `device.window`. The frame never reads
 * `window` itself; a shell that is not a browser answers the key its own way.
 */
import { cssViewport } from "@ohmail/app-logic/geometry";
import type { Pointer, WindowFacts } from "../device.js";
import type { Signal } from "../signals.js";

const COARSE = "(pointer: coarse)";
const STILL = "(prefers-reduced-motion: reduce)";

function factsOf(win: Window): WindowFacts {
  const pointer: Pointer = win.matchMedia?.(COARSE).matches ? "coarse" : "fine";
  const width = win.innerWidth;
  const layoutWidth = cssViewport(win).width;
  return {
    width,
    ...(layoutWidth === width ? {} : { layoutWidth }),
    height: win.innerHeight,
    pointer,
    posture: "flat",
    reducedMotion: win.matchMedia?.(STILL).matches ?? false,
  };
}

const same = (a: WindowFacts, b: WindowFacts): boolean =>
  a.width === b.width &&
  a.layoutWidth === b.layoutWidth &&
  a.height === b.height &&
  a.pointer === b.pointer &&
  a.posture === b.posture &&
  a.reducedMotion === b.reducedMotion;

/** Window signals that mark a changed view: a resize, and a page shown again from the browser's cache. */
export function watchViewport(win: Window, refresh: () => void): () => void {
  const restored = (event: PageTransitionEvent): void => {
    if (event.persisted) refresh();
  };
  win.addEventListener("resize", refresh);
  win.addEventListener("pageshow", restored);
  return () => {
    win.removeEventListener("resize", refresh);
    win.removeEventListener("pageshow", restored);
  };
}

/** The window's facts, read again on a resize and on a change of pointer or motion; one object while nothing moved. */
export function browserWindowFacts(win: Window): Signal<WindowFacts> {
  let held = factsOf(win);
  return {
    read() {
      const now = factsOf(win);
      if (!same(now, held)) held = now;
      return held;
    },
    subscribe(changed) {
      const queries = [COARSE, STILL].map((q) => win.matchMedia?.(q)).filter((q): q is MediaQueryList => !!q);
      let layoutWidth = cssViewport(win).width;
      const refresh = () => {
        layoutWidth = cssViewport(win).width;
        changed();
      };
      const watch = win.document.defaultView?.MutationObserver;
      const observer =
        watch &&
        new watch(() => {
          if (cssViewport(win).width !== layoutWidth) refresh();
        });
      observer?.observe(win.document.documentElement, { attributes: true, attributeFilter: ["style"] });
      const stopViewport = watchViewport(win, refresh);
      for (const q of queries) q.addEventListener("change", changed);
      return () => {
        observer?.disconnect();
        stopViewport();
        for (const q of queries) q.removeEventListener("change", changed);
      };
    },
  };
}

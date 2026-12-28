/**
 * THE BROWSER'S WINDOW, AS A SIGNAL: what a browser shell hands the frame as `device.window`. The frame never reads
 * `window` itself; a shell that is not a browser answers the key its own way.
 */
import { cssViewport } from "@ohmail/app-logic/geometry";
import type { Pointer, WindowFacts } from "../device.js";
import type { Signal } from "../signals.js";

const COARSE = "(pointer: coarse)";
const STILL = "(prefers-reduced-motion: reduce)";

/** An old or thin host may answer matchMedia with a query that knows only matches, or only the older listeners. */
interface PocketQuery {
  addEventListener?: (type: string, fn: () => void) => void;
  removeEventListener?: (type: string, fn: () => void) => void;
  addListener?: (fn: () => void) => void;
  removeListener?: (fn: () => void) => void;
}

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

/** Window signals that mark a changed view: a resize, a cached page returned, and a parked tab made visible. */
export function watchViewport(win: Window, refresh: () => void): () => void {
  const restored = (event: PageTransitionEvent): void => {
    if (event.persisted) refresh();
  };
  const doc = win.document;
  const seen = (): void => {
    if (doc?.visibilityState === "visible") refresh();
  };
  win.addEventListener("resize", refresh);
  win.addEventListener("pageshow", restored);
  doc?.addEventListener("visibilitychange", seen);
  return () => {
    win.removeEventListener("resize", refresh);
    win.removeEventListener("pageshow", restored);
    doc?.removeEventListener("visibilitychange", seen);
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
      const queries = [COARSE, STILL]
        .map((q) => win.matchMedia?.(q))
        .filter((q): q is MediaQueryList & PocketQuery => !!q);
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
      const stopQueries = queries.map((q) => {
        if (typeof q.addEventListener === "function") {
          q.addEventListener("change", changed);
          return () => q.removeEventListener?.("change", changed);
        }
        q.addListener?.(changed);
        return () => q.removeListener?.(changed);
      });
      return () => {
        observer?.disconnect();
        stopViewport();
        for (const stop of stopQueries) stop();
      };
    },
  };
}

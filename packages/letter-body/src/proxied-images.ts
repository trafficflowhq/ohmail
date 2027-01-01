/**
 * PROXIED PICTURES ARE ASKED FOR A FEW AT A TIME, FOR THE WHOLE TAB.
 *
 * A message frame runs no script, so every `<img src>` and every CSS `url()` in it starts at parse
 * and `loading="lazy"` is ignored there. A view that mounts several picture-heavy letters therefore
 * asked `GET /img` for all of them at once: one tab's Screener drew 27 newsletters of 40 pictures,
 * 1,080 requests in six seconds, and the API's database pool filled for everyone. The sanitizer
 * now parks each proxied src in {@link DEFERRED_SRC_ATTR} over a blank, and each inline style or
 * `<style>` sheet with proxied `url()`s in its parked form (those urls as `none`), the live form in
 * {@link DEFERRED_STYLE_ATTR} or {@link DEFERRED_SHEET_ATTR} and its urls in {@link DEFERRED_URLS_ATTR}.
 * This queue hands them out once the frame has loaded, at most {@link PROXIED_IMAGES_IN_FLIGHT} in
 * flight. Pictures on the screen start before all others, and then those of the letter nearest to the screen. A CSS url is fetched by
 * a probe `<img>` of the frame's own document, so the live style swapped in once its urls have
 * ended finds them already loaded there and asks for none of them again. A url whose probe did not
 * load is swapped in as `none` until the reader retries it.
 *
 * A picture's end is read off `complete` on a timer rather than from its events: a sandboxed
 * frame without scripts calls no listener in WebKit. A picture whose frame went away (its
 * document has no window any more) or that outstays {@link SLOT_MAX_MS} frees its slot too.
 */
import { restyle } from "./narrow-fit";

/** Where the sanitizer parks a proxied picture's url until the queue starts it. */
export const DEFERRED_SRC_ATTR = "data-ohmail-src";
/** An inline style with its proxied `url()`s, swapped in once they have loaded. */
export const DEFERRED_STYLE_ATTR = "data-ohmail-style";
/** A `<style>` sheet's text with its proxied `url()`s, swapped in once they have loaded. */
export const DEFERRED_SHEET_ATTR = "data-ohmail-sheet";
/** The proxied urls a parked style or sheet waits for, a JSON array. */
export const DEFERRED_URLS_ATTR = "data-ohmail-css-src";
/** Proxied CSS beacons, which cannot be retried. */
const DEFERRED_CSS_PIXELS_ATTR = "data-ohmail-css-pixels";
/** A parked picture's temporary size: flat for an unknown height, or the declared ratio. */
export const PARK_FLAT_ATTR = "data-ohmail-parkflat";
/** Pictures in flight at once, per tab: what a browser allows one host over HTTP/1.1. */
export const PROXIED_IMAGES_IN_FLIGHT = 6;
const POLL_MS = 50;
/** Past the proxy's own fetch budget: a slot is never held longer than this. */
const SLOT_MAX_MS = 15_000;
/** The app's own deadline for a picture: a request older than this is answered or lost. */
const REQUEST_MAX_MS = 60_000;

export type ResolveImage = (address: string) => Promise<string | null>;

export interface ProxiedImageQueue {
  /**
   * Start the parked pictures of a frame's document that has just loaded. `repaint` runs the writing of live styles
   * and sheets, for a caller that has colours of its own in the document.
   */
  admit(
    doc: Document | null | undefined, reportFailure?: (failed: boolean) => void, resolve?: ResolveImage,
    repaint?: (write: () => void) => void,
  ): void;
  release(doc: Document): void;
  retry(doc: Document): void;
  /** How many pictures are being fetched now. */
  inFlight(): number;
}

/** One fetch: `start` begins it and gives the image whose `complete` ends it; `settle` runs at its end. */
interface Task {
  owner: Element;
  address: string;
  start(src: string): HTMLImageElement;
  resolve?: ResolveImage;
  settle(failed: boolean, paints: Set<() => void>): void;
  retryable?: boolean;
}

const live = (el: Element): boolean => el.isConnected && el.ownerDocument.defaultView !== null;

function urlsOf(el: Element, attr: string): Set<string> {
  try {
    const urls: unknown = JSON.parse(el.getAttribute(attr) ?? "[]");
    return new Set(Array.isArray(urls) ? urls.filter((u): u is string => typeof u === "string" && u !== "") : []);
  } catch {
    return new Set();
  }
}

/** Park the proxied CSS urls and identify beacons that cannot be retried. */
export function deferCss(el: Element, images: ReadonlyMap<string, boolean>): void {
  const urls = urlsOf(el, DEFERRED_URLS_ATTR);
  const pixels = urlsOf(el, DEFERRED_CSS_PIXELS_ATTR);
  for (const [url, pixel] of images) {
    urls.add(url);
    if (pixel) pixels.add(url);
  }
  el.setAttribute(DEFERRED_URLS_ATTR, JSON.stringify([...urls]));
  if (pixels.size > 0) el.setAttribute(DEFERRED_CSS_PIXELS_ATTR, JSON.stringify([...pixels]));
}

/** Each `failed` url out of a live css text, as the sanitizer wrote it (`url("…")`), as `none`. */
function without(css: string, failed: ReadonlySet<string>, resolved: ReadonlyMap<string, string>): string {
  for (const url of failed) {
    const written = url.replace(/[\\"]/g, "\\$&").replace(/[\n\r\f]/g, ""); // MessageBody's `cssString`
    css = css.replaceAll(`url("${written}")`, "none");
  }
  if (resolved.size === 0) return css;
  // One pass over the sheet: per-url replaceAll cost grows with the picture count of a newsletter.
  return css.replace(/url\("([^"\\]*)"\)/g, (match, address: string) => {
    if (failed.has(address)) return match;
    const data = resolved.get(address);
    return data === undefined ? match : `url("${data}")`;
  });
}

function cssTasks(el: Element): Task[] {
  const style = el.getAttribute(DEFERRED_STYLE_ATTR);
  const sheet = el.getAttribute(DEFERRED_SHEET_ATTR);
  const urls = urlsOf(el, DEFERRED_URLS_ATTR);
  const pixels = urlsOf(el, DEFERRED_CSS_PIXELS_ATTR);
  const pending = new Set(urls);
  const unavailable = new Set<string>();
  const resolved = new Map<string, string>();
  const apply = (): void => {
    if (style !== null) restyle(el as HTMLElement, without(style, unavailable, resolved));
    if (sheet !== null) el.textContent = without(sheet, unavailable, resolved);
    el.removeAttribute(DEFERRED_STYLE_ATTR);
    el.removeAttribute(DEFERRED_SHEET_ATTR);
    el.removeAttribute(DEFERRED_URLS_ATTR);
    el.removeAttribute(DEFERRED_CSS_PIXELS_ATTR);
  };
  if (pending.size === 0) apply();
  return [...urls].map((url) => ({
    owner: el,
    address: url,
    start: (src) => {
      const probe = el.ownerDocument.createElement("img");
      if (src !== url) resolved.set(url, src);
      probe.src = src;
      return probe;
    },
    settle: (failed, paints) => {
      const first = pending.delete(url);
      if (failed) unavailable.add(url);
      const recovered = !failed && unavailable.delete(url);
      // Collect the repaint instead of running it here: a pass can end several urls of one sheet.
      if (pending.size === 0 && (first || recovered)) paints.add(apply);
    },
    retryable: !pixels.has(url),
  }));
}

/** Where a letter's frame stands now, and how high the screen is. */
function standing(doc: Document): { screen: number; top: number; bottom: number } {
  const frame = doc.defaultView?.frameElement;
  const { top = 0, bottom = 0 } = frame?.getBoundingClientRect() ?? {};
  return { screen: frame?.ownerDocument.documentElement.clientHeight ?? 0, top, bottom };
}

/** The place in a lane of the letter nearest to the screen, the newest of several that are on it. */
function nearest(lane: readonly Task[][]): number {
  if (lane.length < 2) return 0;
  const away = lane.map(([task]) => {
    if (!task || !live(task.owner)) return 0;
    const { screen, top, bottom } = standing(task.owner.ownerDocument);
    return Math.max(0, top - screen, -bottom);
  });
  return away.indexOf(Math.min(...away));
}

/** A letter's parked pictures: those on the screen where its frame stands now, and the rest. */
function tasksOf(doc: Document): { first: Task[]; rest: Task[] } {
  const first: Task[] = [];
  const rest: Task[] = [];
  const { screen, top } = standing(doc);
  for (const el of doc.querySelectorAll(`[${DEFERRED_SRC_ATTR}],[${DEFERRED_URLS_ATTR}]`)) {
    // Style sheets can name many pictures without revealing where any will be displayed.
    const box = el.tagName === "STYLE" ? null : el.getBoundingClientRect();
    const drawn = box !== null && (box.width > 0 || box.height > 0);
    const tasks = drawn && top + box.top < screen && top + box.bottom >= 0 ? first : rest;
    const src = el.tagName === "IMG" ? el.getAttribute(DEFERRED_SRC_ATTR) : null;
    if (src) {
      tasks.push({
        owner: el,
        address: src,
        start: (value) => {
          el.removeAttribute(DEFERRED_SRC_ATTR);
          el.removeAttribute("src");
          el.setAttribute("src", value);
          return el as HTMLImageElement;
        },
        // A picture that never came keeps its waiting size: the blank would stand as high as it is wide.
        settle: () => { if (!el.hasAttribute(DEFERRED_SRC_ATTR)) el.removeAttribute(PARK_FLAT_ATTR); },
        retryable: !el.hasAttribute("data-ohmail-pixel"),
      });
    }
    if (el.hasAttribute(DEFERRED_URLS_ATTR)) tasks.push(...cssTasks(el));
  }
  return { first, rest };
}

export function createProxiedImageQueue(max = PROXIED_IMAGES_IN_FLIGHT): ProxiedImageQueue {
  /** One batch per admitted document, newest first: what is on the screen, and after all of it the rest. */
  const ahead: Task[][] = [];
  const waiting: Task[][] = [];
  type Flight = { image?: HTMLImageElement; at: number; refused?: boolean };
  const flying = new Map<Flight, Task>();
  /** When each unanswered request of a host was sent: its slot may be given on and its letter closed, it still loads. */
  const asking = new Set<{ at: number }>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const failures = new WeakMap<Document, Task[]>();
  const reports = new WeakMap<Document, (failed: boolean) => void>();
  const repaints = new WeakMap<Document, (write: () => void) => void>();

  /** Takes a task back from where it waits for its picture; false where it has one, or its letter let it go. */
  const recall = (task: Task): boolean => {
    for (const [flight, flown] of flying) if (flown === task) return !flight.image && flying.delete(flight);
    for (const batch of [...ahead, ...waiting]) {
      const at = batch.indexOf(task);
      if (at >= 0) return batch.splice(at, 1).length > 0;
    }
    const doc = task.owner.ownerDocument;
    const failed = failures.get(doc);
    const at = failed?.indexOf(task) ?? -1;
    if (!failed || at < 0) return false;
    failed.splice(at, 1);
    if (failed.length === 0) {
      failures.delete(doc);
      reports.get(doc)?.(false);
    }
    return true;
  };

  const next = (): Task | undefined => {
    for (const lane of [ahead, waiting]) {
      while (lane.length > 0) {
        const at = nearest(lane);
        const task = lane[at]!.shift();
        if (lane[at]!.length === 0) lane.splice(at, 1);
        if (task && live(task.owner)) return task;
      }
    }
  };

  /** A slow line is not given more: past twice the slots, unanswered requests only slow each other down. */
  const lineIsFull = (now: number): boolean => {
    for (const request of asking) if (now - request.at > REQUEST_MAX_MS) asking.delete(request);
    return asking.size >= 2 * max;
  };

  const pump = (): void => {
    // Monotonic time: a wall clock correction must not age flights out or in.
    const now = performance.now();
    const painted = new Map<Document, Set<() => void>>();
    for (const [flight, task] of flying) {
      const { image, at, refused } = flight;
      const gone = !live(task.owner);
      if (refused || image?.complete || gone || now - at > SLOT_MAX_MS) {
        flying.delete(flight);
        if (gone) continue;
        const failedLoad = !image?.complete || image.naturalWidth === 0;
        const doc = task.owner.ownerDocument;
        const paints = painted.get(doc) ?? new Set();
        painted.set(doc, paints);
        task.settle(failedLoad, paints);
        if (task.retryable && failedLoad) {
          const failed = failures.get(doc);
          if (failed) failed.push(task);
          else failures.set(doc, [task]);
          reports.get(doc)?.(true);
        }
      }
    }
    for (const [doc, paints] of painted) {
      const write = (): void => { for (const paint of paints) paint(); };
      if (paints.size > 0) (repaints.get(doc) ?? ((run) => run()))(write);
    }
    while (flying.size < max && !lineIsFull(now)) {
      const task = next();
      if (!task) break;
      const flight: Flight = { at: now };
      flying.set(flight, task);
      if (task.resolve) {
        // Count the request and decode against the same slot. A retry owns a different flight.
        const request = { at: now };
        asking.add(request);
        void task.resolve(task.address).finally(() => asking.delete(request)).then((data) => {
          if (!live(task.owner)) return;
          if (!data || !/^data:image\/(?:png|jpeg|gif|webp|avif|bmp|x-icon|vnd\.microsoft\.icon|apng);base64,[a-z0-9+/]+=*$/i.test(data)) {
            flight.refused = true;
            return;
          }
          if (flying.has(flight)) {
            flight.image = task.start(data);
          } else if (recall(task)) {
            // On a slow line a picture can come after its slot was given on. It is here: it is drawn.
            flying.set({ at: performance.now(), image: task.start(data) }, task);
            pump();
          }
        }).catch(() => { flight.refused = true; });
      } else {
        flight.image = task.start(task.address);
      }
    }
    if (timer === null && flying.size + ahead.length + waiting.length > 0) {
      timer = setTimeout(() => {
        timer = null;
        pump();
      }, POLL_MS);
    }
  };

  return {
    admit(doc, reportFailure, resolve, repaint) {
      if (doc && reportFailure) reports.set(doc, reportFailure);
      if (doc && repaint) repaints.set(doc, repaint);
      const { first, rest } = doc ? tasksOf(doc) : { first: [], rest: [] };
      if (resolve) for (const task of [...first, ...rest]) task.resolve = resolve;
      if (first.length > 0) ahead.unshift(first);
      if (rest.length > 0) waiting.unshift(rest);
      pump();
    },
    release(doc) {
      // Batches belong to one frame. A late resolver holds only its flight, never the document.
      for (const lane of [ahead, waiting]) {
        for (let i = lane.length - 1; i >= 0; i--) {
          if (lane[i]?.[0]?.owner.ownerDocument === doc) lane.splice(i, 1);
        }
      }
      for (const [flight, task] of flying) {
        if (task.owner.ownerDocument !== doc) continue;
        flying.delete(flight);
        flight.image?.removeAttribute("src");
      }
      failures.delete(doc);
      reports.delete(doc);
      repaints.delete(doc);
      if (!flying.size && timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      if (ahead.length + waiting.length > 0) pump();
    },
    retry(doc) {
      const failed = failures.get(doc);
      if (!failed) return;
      failures.delete(doc);
      reports.get(doc)?.(false);
      ahead.unshift(failed);
      pump();
    },
    inFlight: () => flying.size,
  };
}

/** The tab's one queue: every message frame shares the budget. */
export const proxiedImages: ProxiedImageQueue = createProxiedImageQueue();

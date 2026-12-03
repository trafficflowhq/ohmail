/**
 * THE PRE-PAINT STAMP - the first frame is the person's face and scheme.
 *
 * The window's BLOCKING head script (`<script src="./boot-stamp.js">`, no module, defer or
 * async), built to its own file by the boot-stamp plugin in `vite.config.ts`. It ran from
 * `main.tsx` before, which the document loads as a module script and therefore defers: measured
 * on the Omarchy guest, 278 ms of the paper face's canvas at the start of every launch. Not
 * inline because `script-src 'self'` lives in two homes and a hash would have to be kept in step
 * with this file in both. The mapping law is out of reach here - `omarchy-paint.ts` says why.
 */
import { paintCachedOmarchyPalette } from "./omarchy-paint.js";
import { applyDesktopTextSize, readTextSize } from "./text-zoom.js";

/* SETTINGS → TEXT SIZE. The shell already applied the size it kept before the window's first
   frame (`text_scale.rs`); this hands it the stored one, which is the setting — the two differ
   only after the store was cleared or written elsewhere, and then this corrects the kept copy. */
void applyDesktopTextSize(readTextSize());

/* The THEME. `themeInitScript()` from @ohmail/ui exists for server-rendered pages, which
   inline it as a <script>; the desktop CSP forbids inline scripts, so the same contract is
   executed here from a file instead: an explicit preference is stamped on <html>, absent
   means follow the system. */
try {
  const stored = localStorage.getItem("ohmail.theme");
  if (stored === "light" || stored === "dark") document.documentElement.dataset.theme = stored;
} catch {
  /* storage blocked — tokens.css falls back to prefers-color-scheme */
}

/* …and the FACE/LAYOUT halves of the same contract (review-caught: the axis went opt-in and
   the desktop is a host that DID wire the controls — the shared Settings Look row — and
   carries the Omarchy live feed, whose CSS is scoped to [data-face="mono"]). The
   provider re-resolves after mount; this stamp only kills the pre-paint flash. Each storage
   read sits in its own try so a blocked jar still reaches the Linux detection. */
{
  let face: string | null = null;
  /* "ohmarchy" is the look's former stored name: read as Mono, and the provider writes the new
     value after mount. */
  try { face = localStorage.getItem("ohmail.face"); } catch { /* blocked — fall through */ }
  if (face === "ohmarchy") face = "mono";
  if (face !== "paper" && face !== "mono") {
    try { face = localStorage.getItem("ohmail.face.account"); } catch { /* fall through */ }
    if (face === "ohmarchy") face = "mono";
  }
  if (face !== "paper" && face !== "mono") {
    face = /Linux/.test(navigator.platform ?? "") && !/Android|CrOS/.test(navigator.userAgent ?? "")
      ? "mono" : "paper";
  }
  if (face === "mono") document.documentElement.dataset.face = "mono";
  /* …and the THEME ITSELF, from the last launch. The feed cannot answer before the window
     paints — its command is a round trip to the shell — so without this the first frames wear
     the static face block, whose light side is a warm cream, and a dark desktop opens on a pale
     flash. The cached set carries all three scheme states, so the stamp above decides which one
     shows, and the feed's first pull then fades whatever actually changed. */
  if (face === "mono") paintCachedOmarchyPalette();
  /* …or, where Mono does not follow the desktop theme (no Omarchy set was ever kept), the Mono
     palette chosen last, as `ThemeProvider` keeps its rule for exactly this stamp. */
  if (face === "mono" && !document.documentElement.hasAttribute("data-omarchy")) {
    try {
      const css = localStorage.getItem("ohmail.palette.css");
      if (css) {
        const style = document.createElement("style");
        style.id = "ohmail-mono-palette";
        style.textContent = css;
        document.head.appendChild(style);
      }
    } catch { /* blocked — Mono's own pair stands */ }
  }
  let layout: string | null = null;
  try { layout = localStorage.getItem("ohmail.layout"); } catch { /* blocked */ }
  if (layout === "zero") document.documentElement.dataset.layout = "zero";
}

/* THE FRAME'S THREE STAMPS - the scheme, the device and the pointer - as `@ohmail/app/frame/boot` writes them,
   written out here because this file may import no package (`first-frame-is-the-scheme.test.ts`). The frame owns
   them once it mounts; this says the same thing before the first paint. */
{
  const root = document.documentElement;
  const theme = root.getAttribute("data-theme");
  const dark = theme === "dark" || (theme !== "light" && !!window.matchMedia?.("(prefers-color-scheme: dark)").matches);
  const coarse = !!window.matchMedia?.("(pointer: coarse)").matches;
  const width = window.innerWidth;
  root.setAttribute("data-scheme", dark ? "dark" : "light");
  root.setAttribute("data-device", width < 700 ? "phone" : width < 840 || coarse ? "fold" : "desktop");
  root.setAttribute("data-touch", coarse ? "1" : "0");
}

/* THE COLUMN WIDTHS ARE NOT HERE, and that is a measured boundary rather than an oversight:
   `stampColumns` lives in `column-store.ts`, which reaches `persisted-ui.ts`, which imports
   React — the whole framework in the paint-blocking file for three numbers. It stays in
   `main.tsx`, where it always ran, ahead of `createRoot`. Geometry that arrives a paint late
   reflows; a face that arrives a paint late is the wrong colours, which is this file's job. */

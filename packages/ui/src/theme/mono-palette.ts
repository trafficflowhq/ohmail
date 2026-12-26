/**
 * MONO'S CHOSEN PALETTE, PAINTED: one <style> holding the palette's rule, written by the same
 * builder and fence the desktop's live theme feed uses (`@ohmail/tokens/omarchy-rule`), so a
 * palette is scoped to `data-face="mono"` and keeps the scheme axis exactly as the feed does.
 * The token sets load only when a palette is worn; Standard needs none (the static face block).
 */
import { omarchyRuleText } from "@ohmail/tokens/omarchy-rule";
import { loadMonoPaletteSets } from "@ohmail/tokens/mono-palettes";
import { withSchemeTransition } from "./scheme-transition.js";

/** The one style element a worn palette owns; the pre-paint stamp creates it under the same id. */
export const MONO_PALETTE_STYLE_ID = "ohmail-mono-palette";

/** Where the painted rule is kept beside the choice, for the next boot's pre-paint stamp. */
export const MONO_PALETTE_CSS_KEY = "ohmail.palette.css";

/** The rule text for one palette, or null for Standard and for a slug this build does not carry. */
export async function monoPaletteRule(slug: string | null): Promise<string | null> {
  if (slug === null) return null;
  const { MONO_PALETTE_SETS } = await loadMonoPaletteSets();
  const set = Object.hasOwn(MONO_PALETTE_SETS, slug) ? MONO_PALETTE_SETS[slug] : undefined;
  if (!set) return null;
  const other = set.mode === "dark" ? set.light : set.dark;
  return omarchyRuleText({ ...set[set.mode] }, set.mode, { ...other });
}

/**
 * Wear one palette (or none): writes or removes the style element and answers the rule it wrote.
 * `alive` is asked after the sets have loaded, so a choice overtaken by a newer one paints nothing.
 */
export async function paintMonoPalette(slug: string | null, alive: () => boolean): Promise<string | null> {
  if (typeof document === "undefined") return null;
  const css = await monoPaletteRule(slug);
  if (!alive()) return null;
  const existing = document.getElementById(MONO_PALETTE_STYLE_ID);
  if (css === null) {
    // The callback can run after a newer choice repainted; recheck before touching the element.
    if (existing) withSchemeTransition(() => alive() && existing.remove());
    return null;
  }
  let style = existing as HTMLStyleElement | null;
  if (!style) {
    style = document.createElement("style");
    style.id = MONO_PALETTE_STYLE_ID;
    document.head.appendChild(style);
  }
  const el = style;
  if (el.textContent !== css)
    withSchemeTransition(() => {
      if (alive()) el.textContent = css;
    });
  return css;
}

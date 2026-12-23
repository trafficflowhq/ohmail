/**
 * WHAT THE PAGE DOES NOT SHOW STAYS OUT OF THE LETTER. The clipboard carries every text that has a place in the page,
 * seen or not: a line for screen readers, an answer behind a button, the source of a script. A person would send
 * what they never saw. Read off the element and its own style, which is all the markup says of it.
 *
 * A WORD THE PERSON SAW NEVER GOES: only what no browser draws, whatever stands around it, is left out. Where the
 * markup leaves that open the text stays, for a line too many is seen in the letter and a missing one is not.
 */

/** A text size a `font` states with the rest of the type; without a number it is one that shows. */
const FONT_SIZE = /(?:^|\s)(0|[\d.]+(?:px|pt|r?em|ex|ch|%|v\w+|pc|in|cm|mm|q))(?=\s*\/|\s)/;

/** An element's own declarations, names and values in lower case. */
export function stated(el: Element | null): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  for (const declaration of (el?.getAttribute("style") ?? "").split(";")) {
    const at = declaration.indexOf(":");
    if (at < 0) continue;
    const name = declaration.slice(0, at).trim().toLowerCase();
    const value = declaration
      .slice(at + 1)
      .replace(/!\s*important/i, "")
      .trim()
      .toLowerCase();
    if (!value) continue;
    out.set(name, value);
    if (name === "font")
      out.set("font-size", value === "inherit" ? value : (FONT_SIZE.exec(value)?.[1] ?? "medium"));
  }
  return out;
}

/** Never text of the page, whatever a style draws them as. */
const NO_TEXT = "script, style, template, noscript, title, object";
/** Not drawn of themselves; a page whose style states how they are drawn shows them. */
const UNDRAWN = "[hidden], dialog:not([open])";

/** Boxes with a height of their own. A line's words have none, and a table's cells grow with what they hold. */
const BOX_TAG =
  /^(?:ADDRESS|ARTICLE|ASIDE|BLOCKQUOTE|CENTER|D[DLT]|DETAILS|DIALOG|DIV|FIGCAPTION|FIGURE|FOOTER|FORM|H[1-6]|HEADER|HGROUP|LI|MAIN|NAV|OL|P|PRE|SECTION|SUMMARY|UL)$/;
const BOX_DISPLAY = /^(?:block|flow-root|list-item|(?:inline-)?(?:flex|grid)|inline-block)$/;
/** What gives a box room beside its size, or a size over the stated one. */
const ROOM = /^(?:padding|min-height|min-width|min-block|min-inline|flex$|flex-grow|flex-basis)/;
const NO_ROOM = /^(?:(?:0(?:\.0+)?[a-z%]*|auto)\s*)+$|^(?:none|initial|unset|0 1 auto)$/;
/** The lengths a page writes to put something out of sight. `-1920px` is a row of pictures at its second one. */
const FAR = /^-(?:9{3,}|[1-9]0{3,})(?:\.0*)?(?:px|em|rem)$/;
/** What a browser draws in a size and with an indent of its own, whatever holds around it. */
const OWN_TYPE = "button, select, textarea, table, font[size], [font-size]";
/** Sizes and places that bring a box back which starts far outside. */
const REACH = /^(?:width|height|min-width|min-height|padding.*|left|top)$/;

type Style = ReadonlyMap<string, string>;

/** A length in pixels; `NaN` where the markup alone does not say it (a share, a word, a sum). */
function px(value: string | undefined): number {
  const [, number, unit] = /^([-+]?[\d.]+)([a-z]*)$/.exec(value ?? "") ?? [];
  const n = parseFloat(number ?? "");
  if (n === 0 || unit === "px") return n;
  return n * ({ pt: 4 / 3, em: 16, rem: 16 }[unit ?? ""] ?? NaN);
}

/** The smaller of a size and its limit, of those the markup says. */
const least = (...values: (string | undefined)[]): number =>
  Math.min(Infinity, ...values.map(px).filter((n) => !Number.isNaN(n)));

const isPlaced = (style: Style): boolean => /^(?:absolute|fixed)$/.test(style.get("position") ?? "");
/** Is something inside placed by itself, so that it can stand where the box around it does not? */
const holds = (el: Element, position: RegExp): boolean =>
  Array.from(el.querySelectorAll('[style*="position" i]')).some((e) =>
    position.test(stated(e).get("position") ?? ""),
  );

/**
 * Is the box cut off at nothing? Its width never says so: a cell or a title in a row is given none and grows into what
 * is free. Its height does, or both sides of a line for screen readers, where nothing gives the box room after all.
 */
function isCutToNothing(el: Element, style: Style): boolean {
  const [across, down = across] = (style.get("overflow") ?? "").split(/\s+/);
  // Hidden to the side cuts below as well; clipped to the side alone does not.
  const cut =
    /^(?:hidden|clip)$/.test(style.get("overflow-y") ?? down) ||
    (style.get("overflow-x") ?? across) === "hidden";
  const height = least(style.get("height"), style.get("max-height"));
  const width = least(style.get("width"), style.get("max-width"));
  if (!cut || !(height === 0 || (height <= 1 && width <= 1))) return false;
  if ([...style].some(([name, value]) => ROOM.test(name) && !NO_ROOM.test(value))) return false;
  const isFrame = /^(?:relative|absolute|fixed|sticky)$/.test(style.get("position") ?? "");
  return !holds(el, isFrame ? /^fixed$/ : /^(?:absolute|fixed)$/);
}

/** Is this placed box put off the page to the left or above, where nobody can scroll, or clipped to nothing? */
function isPutAway(el: Element, style: Style): boolean {
  const corners = /^rect\((.*)\)$/.exec(style.get("clip") ?? "")?.[1].match(/-?[\d.]+/g) ?? [];
  if (corners.length === 4 && new Set(corners.map(Number)).size === 1) return true;
  if (/^inset\((?:50%\)|100%)/.test(style.get("clip-path") ?? "")) return true;
  const out = (name: string): number => (FAR.test(style.get(name) ?? "") ? -px(style.get(name)) : 0);
  /* Held at its other side as well, moved once more, or as large as it is far out: it reaches back into the page. */
  const held = (side: string): boolean => (style.get(side) ?? "auto") !== "auto";
  if ((style.get("transform") ?? "none") !== "none" || style.has("translate")) return false;
  const sizes = [...style].flatMap(([name, value]) => (REACH.test(name) ? value.split(/\s+/) : []));
  const reach = sizes.map((v) => (/%$/.test(v) && parseFloat(v) > 100 ? Infinity : px(v) || 0));
  const off = Math.max(
    held("right") ? 0 : out("left"),
    held("bottom") ? 0 : out("top"),
    out("margin-left"),
    out("margin-top"),
  );
  return off > Math.max(0, ...reach) && !holds(el, /^(?:absolute|fixed)$/);
}

/** Is the whole element out of sight, with everything in it? */
function isUnseen(el: Element): boolean {
  const style = stated(el);
  const display = style.get("display");
  if (display === "none" || (display === undefined && el.matches(UNDRAWN))) return true;
  // No box at all: only what stands inside is drawn.
  if (display === "contents") return false;
  if (isPlaced(style) && isPutAway(el, style)) return true;
  const isBox = display === undefined ? BOX_TAG.test(el.nodeName) : BOX_DISPLAY.test(display);
  return (
    (isBox || isPlaced(style)) && (style.get("content-visibility") === "hidden" || isCutToNothing(el, style))
  );
}

/** The value of `name` that holds for this node: its own nearest statement, which goes over those around it. */
function holding(node: Node, name: string): string {
  for (let el = node.parentElement; el; el = el.parentElement) {
    const value = stated(el).get(name);
    if (value !== undefined && value !== "inherit" && value !== "unset") return value;
    if (/^(?:font-size|text-indent)$/.test(name) && el.matches(OWN_TYPE)) return "";
  }
  return "";
}

/** Takes out of `root` what the page did not show. */
export function dropUnseen(root: Element): void {
  for (const el of Array.from(root.querySelectorAll(NO_TEXT))) el.remove();
  for (const box of Array.from(root.querySelectorAll("details:not([open])")))
    for (const node of Array.from(box.childNodes)) if (node.nodeName !== "SUMMARY") box.removeChild(node);
  for (const el of Array.from(root.querySelectorAll(`[style], ${UNDRAWN}`))) if (isUnseen(el)) el.remove();
  /* These are taken back by a box inside: the text goes, and what shows itself again stays. */
  if (!root.querySelector('[style*="visibility" i], [style*="font" i], [style*="text-indent" i]')) return;
  const texts = root.ownerDocument.createTreeWalker(root, 4 /* text */);
  const unseen: Node[] = [];
  while (texts.nextNode()) {
    const { currentNode } = texts;
    if (
      /^(?:hidden|collapse)$/.test(holding(currentNode, "visibility")) ||
      parseFloat(holding(currentNode, "font-size")) === 0 ||
      (FAR.test(holding(currentNode, "text-indent")) &&
        !/^(?:right|end)$/.test(holding(currentNode, "text-align")))
    )
      unseen.push(currentNode);
  }
  for (const node of unseen) node.parentNode?.removeChild(node);
}

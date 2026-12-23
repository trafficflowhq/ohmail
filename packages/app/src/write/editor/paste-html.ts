/**
 * A PASTE's MARKUP, ITS LINES AS LINES: the half of the paste rule (`paste.ts`) that reads markup from a page or another
 * program before ProseMirror parses it.
 *
 * EVERY WORD THAT WAS COPIED STANDS IN THE LETTER, and stands apart from the next one. The editor knows few of the
 * shapes a page is built of, and the parser drops the others' tags and runs their words together; so what set two
 * words apart on the page (a cell, a caption, a box) is read here as a line or a gap before the parser sees it.
 * What the page did not show is not copied (`paste-unseen.ts`).
 */
import { dropUnseen, stated } from "./paste-unseen.js";

/* ── markup ───────────────────────────────────────────────────────────────────────────────── */

/** Block elements other than the two that hold lines; the schema decides what they become. */
const BLOCKS = new Set([
  "ADDRESS",
  "ARTICLE",
  "ASIDE",
  "BLOCKQUOTE",
  "CAPTION",
  "CENTER",
  "DD",
  "DETAILS",
  "DIV",
  "DL",
  "DT",
  "FIELDSET",
  "FIGCAPTION",
  "FIGURE",
  "FOOTER",
  "FORM",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "HEADER",
  "HGROUP",
  "HR",
  "LEGEND",
  "LI",
  "MAIN",
  "NAV",
  "OL",
  "P",
  "PRE",
  "SECTION",
  "SUMMARY",
  "TABLE",
  "TBODY",
  "TD",
  "TFOOT",
  "TH",
  "THEAD",
  "TR",
  "UL",
]);
/** Boxes the editor's parser does not know as such: it reads their words as part of the line before them. */
const UNKNOWN_BOXES = "center, dd, details, dt, legend, main, nav, summary";
/** What a clipboard puts around the piece that was copied. */
const FRAME = String.raw`\s*(?:(?:<!--[^>]*-->|<!doctype[^>]*>|<\/?(?:html|head|body|meta)\b[^>]*>)\s*)*`;
/** Markup that starts inside a table: the browser's parser would drop its tags, so the table is put around it. */
const TABLE_PART = new RegExp(
  String.raw`^${FRAME}(?=<(?:tr|td|th|thead|tbody|tfoot|col|colgroup|caption)\b)`,
  "i",
);

/** Do these declarations set both vertical margins to zero? `null` when they do not say. */
function zeroMargins(declarations: string): boolean | null {
  let top: string | undefined;
  let bottom: string | undefined;
  for (const d of declarations.split(";")) {
    const at = d.indexOf(":");
    if (at < 0) continue;
    const name = d.slice(0, at).trim().toLowerCase();
    const v = d
      .slice(at + 1)
      .replace(/!important/i, "")
      .trim()
      .split(/\s+/);
    if (name === "margin") [top, bottom] = [v[0], v[2] ?? v[0]];
    else if (name === "margin-top") top = v[0];
    else if (name === "margin-bottom") bottom = v[0];
  }
  const zero = (x: string): boolean => parseFloat(x) === 0;
  if ((top !== undefined && !zero(top)) || (bottom !== undefined && !zero(bottom))) return false;
  return top !== undefined && bottom !== undefined ? true : null;
}

/** The classes a style sheet in the markup gives no vertical margin (`p.MsoNormal{margin:0}`). */
function lineClasses(doc: Document): Set<string> {
  const found = new Set<string>();
  for (const sheet of Array.from(doc.querySelectorAll("style"))) {
    const css = (sheet.textContent ?? "").replace(/\/\*[\s\S]*?\*\/|<!--|-->/g, "");
    for (const rule of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const zero = zeroMargins(rule[2]);
      for (const selector of rule[1].split(",")) {
        const cls = /^\s*(?:p)?\.([\w-]+)\s*$/i.exec(selector)?.[1];
        if (cls && zero === true) found.add(cls);
        else if (cls && zero === false) found.delete(cls);
      }
    }
  }
  return found;
}

type Item = { kind: "line" | "para" | "empty"; content: Node[] };

const blank = (n: Node): boolean => (n.textContent ?? "").replace(/[\s ]/g, "") === "";
const isBr = (n: Node): boolean => n.nodeName === "BR";
const hasBlock = (el: Element): boolean =>
  Array.from(el.querySelectorAll("*")).some((e) => BLOCKS.has(e.nodeName));

/** What the page's own style says an element is drawn as; "" where the markup does not say. */
const drawnAs = (el: Element | null): string => stated(el).get("display") ?? "";
const BOX = /^(?:block|flex|flow-root|grid|list-item|table|table-row|table-caption)$/;
const SIDE_BY_SIDE = /^(?:inline-block|inline-flex|inline-grid|inline-table|table-cell)$/;
const HOLDS_COLUMNS = /^(?:inline-)?(?:flex|grid)$|^table-row$/;
/** A word a page draws letter by letter (each one moves by itself) stays one word. */
const isLetter = (el: Element): boolean => /^\p{L}$/u.test((el.textContent ?? "").trim());

/** The same box as a `<div>`, its own style with it. */
function asDiv(el: Element): void {
  const div = el.ownerDocument.createElement("div");
  for (const name of ["class", "style"]) {
    const value = el.getAttribute(name);
    if (value !== null) div.setAttribute(name, value);
  }
  div.append(...Array.from(el.childNodes));
  el.replaceWith(div);
}

/** Boxes the parser would not see, by name or by the page's style, as `<div>`s; columns with a gap between them. */
function readBoxes(root: Element): void {
  const doc = root.ownerDocument;
  const apart = (a: Node | null, b: Node | null): void => {
    if (a?.nodeType !== 1 || b?.nodeType !== 1 || (isLetter(a as Element) && isLetter(b as Element))) return;
    (a as Element).after(doc.createTextNode(" "));
  };
  const styled = Array.from(root.querySelectorAll("[style]"));
  for (const row of styled)
    if (HOLDS_COLUMNS.test(drawnAs(row)))
      for (const cell of Array.from(row.children)) apart(cell, cell.nextSibling);
  for (const el of styled) {
    if (BLOCKS.has(el.nodeName) || !SIDE_BY_SIDE.test(drawnAs(el))) continue;
    apart(el.previousSibling, el);
    apart(el, el.nextSibling);
  }
  for (const el of Array.from(root.querySelectorAll(UNKNOWN_BOXES))) asDiv(el);
  /* A link or a mark drawn as a box is a box around it: its address and its weight are its own. */
  for (const el of styled) {
    if (!el.parentNode || BLOCKS.has(el.nodeName) || !BOX.test(drawnAs(el))) continue;
    const div = doc.createElement("div");
    el.replaceWith(div);
    div.append(el);
  }
  /* A paragraph cannot hold a box: read back from markup, it would end before each one and leave empty lines. */
  for (const p of Array.from(root.querySelectorAll("p"))) if (hasBlock(p)) asDiv(p);
}

/** Between two cells on one line: wide enough to read as columns, and the line may still wrap there. */
const CELL_GAP = "\u00a0\u00a0 ";

/** The one block an element holds and nothing beside it, as a cell of a document program holds its paragraph. */
function onlyBlock(el: Element): Element | null {
  const words = Array.from(el.childNodes).filter((n) => n.nodeType !== 8 && !blank(n));
  return words.length === 1 && BLOCKS.has(words[0].nodeName) ? (words[0] as Element) : null;
}

/** Does this cell hold one run of words, so that it can stand beside its neighbours on a line? */
function isOneLine(cell: Element): boolean {
  const inner = onlyBlock(cell);
  if (!inner) return !hasBlock(cell);
  return /^(?:DIV|P|H[1-6])$/.test(inner.nodeName) && isOneLine(inner);
}

/** Such a cell's words, with the styles of the cell and of the blocks around them. */
function cellWords(cell: Element): HTMLElement {
  const span = cell.ownerDocument.createElement("span");
  const style = cell.getAttribute("style");
  if (style) span.setAttribute("style", style);
  const inner = onlyBlock(cell);
  if (inner) span.append(cellWords(inner));
  else span.append(...withoutTrailingBreak(Array.from(cell.childNodes)));
  return span;
}

/**
 * A table as lines, for a letter has none: each row a line with its cells apart. A row whose cells hold
 * lines of their own (a page laid out in columns) is its cells one under the other.
 */
function readTables(root: Element): void {
  const doc = root.ownerDocument;
  // The inner tables first: the last in the document's order holds none of those before it.
  for (const table of Array.from(root.querySelectorAll("table")).reverse()) {
    const lines: Element[] = [];
    const line = (...nodes: Node[]): void => {
      const div = doc.createElement("div");
      div.append(...nodes);
      lines.push(div);
    };
    if (table.caption) line(...Array.from(table.caption.childNodes));
    for (const row of Array.from(table.rows)) {
      const cells = Array.from(row.cells).filter((c) => !blank(c));
      if (cells.length === 0) continue;
      if (cells.every(isOneLine))
        line(
          ...cells.flatMap((c, i) => (i > 0 ? [doc.createTextNode(CELL_GAP), cellWords(c)] : [cellWords(c)])),
        );
      else for (const cell of cells) line(...Array.from(cell.childNodes));
    }
    table.replaceWith(...lines);
  }
}

/** The nodes without their last `<br>`, which a browser never draws as a line of its own. */
function withoutTrailingBreak(nodes: Node[]): Node[] {
  let end = nodes.length;
  while (end > 0 && nodes[end - 1].nodeType === 3 && blank(nodes[end - 1])) end -= 1;
  return end > 0 && isBr(nodes[end - 1]) ? nodes.slice(0, end - 1) : nodes;
}

/** Loose inline nodes between blocks: one line, or as many empty lines as they hold `<br>`s. */
function inlineItems(nodes: Node[]): Item[] {
  const words = nodes.some((n) => !isBr(n) && n.nodeType !== 8 && !blank(n));
  if (words) return [{ kind: "line", content: withoutTrailingBreak(nodes) }];
  return nodes.filter(isBr).map(() => ({ kind: "empty", content: [] }));
}

/** A `<div>` or `<p>` holding only inline content, as an item. */
function blockItem(el: Element, lines: ReadonlySet<string>): Item {
  if (blank(el)) return { kind: "empty", content: [] };
  let content = withoutTrailingBreak(Array.from(el.childNodes));
  const style = el.getAttribute("style");
  if (style) {
    // The block's own bold or italic is a style on it; a span keeps it on the words.
    const span = el.ownerDocument.createElement("span");
    span.setAttribute("style", style);
    span.append(...content);
    content = [span];
  }
  if (el.nodeName === "DIV") return { kind: "line", content };
  const own = zeroMargins(style ?? "");
  const line = own ?? Array.from(el.classList).some((c) => lines.has(c));
  return { kind: line ? "line" : "para", content };
}

/**
 * A run of line items and paragraphs as ONE `<p>`: one break between two lines, an empty line
 * where a paragraph stood apart or an empty block stood between; empty lines at the run's edges
 * are the neighbouring blocks' own spacing and go.
 */
function joinRun(doc: Document, items: Item[]): HTMLElement | null {
  const first = items.findIndex((i) => i.kind !== "empty");
  if (first < 0) return null;
  const p = doc.createElement("p");
  let prev: Item | null = null;
  let empties = 0;
  for (const item of items.slice(first)) {
    if (item.kind === "empty") {
      empties += 1;
      continue;
    }
    if (prev) {
      const apart = prev.kind === "para" || item.kind === "para" ? 2 : 1;
      for (let i = Math.max(empties + 1, apart); i > 0; i -= 1) p.append(doc.createElement("br"));
    }
    p.append(...item.content);
    prev = item;
    empties = 0;
  }
  return p;
}

/** Rewrites `el`'s runs of lines and paragraphs, innermost first; code blocks are left whole. */
function readBlocks(el: Element, lines: ReadonlySet<string>): void {
  for (const child of Array.from(el.children)) if (child.nodeName !== "PRE") readBlocks(child, lines);
  const doc = el.ownerDocument;
  let items: Item[] = [];
  let loose: Node[] = [];
  let sources: Node[] = [];
  const endLoose = (): void => {
    items.push(...inlineItems(loose));
    loose = [];
  };
  // Only where blocks stand: the inline content of a line is never taken apart.
  const holdsBlocks = Array.from(el.children).some((c) => BLOCKS.has(c.nodeName) || hasBlock(c));
  const endRun = (before: Node | null): void => {
    endLoose();
    // One item alone too: reading a block takes its words out of it, so it is never left standing empty.
    if (holdsBlocks && items.length > 0) {
      const p = joinRun(doc, items);
      if (p) el.insertBefore(p, before);
      for (const n of sources) if (n.parentNode === el) el.removeChild(n);
    }
    items = [];
    sources = [];
  };
  for (const node of Array.from(el.childNodes)) {
    const elem = node.nodeType === 1 ? (node as Element) : null;
    const textHolder = elem && (elem.nodeName === "DIV" || elem.nodeName === "P") && !hasBlock(elem);
    if (elem && !textHolder && (BLOCKS.has(elem.nodeName) || hasBlock(elem))) {
      endRun(node);
      continue;
    }
    sources.push(node);
    if (elem && textHolder) {
      endLoose();
      items.push(blockItem(elem, lines));
    } else loose.push(node);
  }
  endRun(null);
}

/**
 * Markup from a page or another program, its lines as lines: a `<div>` per line (Gmail, Apple
 * Mail) or a `<p>` with no vertical margin (Google Docs, Outlook, Apple's text programs) is a
 * line; any other `<p>` is a paragraph, set apart by one empty line. ProseMirror's own copies
 * (`data-pm-slice`) are the editor's structure already and pass untouched.
 */
export function htmlAsLines(html: string): string {
  if (html.includes("data-pm-slice") || typeof DOMParser === "undefined") return html;
  const whole = TABLE_PART.test(html) ? `<table>${html.replace(TABLE_PART, "")}</table>` : html;
  const doc = new DOMParser().parseFromString(whole, "text/html");
  const lines = lineClasses(doc);
  dropUnseen(doc.body);
  readBoxes(doc.body);
  readTables(doc.body);
  readBlocks(doc.body, lines);
  return doc.body.innerHTML;
}

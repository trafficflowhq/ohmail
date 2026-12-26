/**
 * A DESIGNED LETTER IN A NARROW COLUMN. The sender's own rules for a narrow window have run; what is still wider than
 * the column is made narrower by its layout, never by shrinking its words until nobody can read them: a table or a box
 * laid out for a desk gives up its fixed width, the widest first, and a picture keeps its shape at the room it has.
 * What is left over by a little is shrunk down to a readable size. A grid that cannot be narrower is panned on its own,
 * and the letter around it stays in its column.
 *
 * All of it is written into the boxes' own styles and remembered here: no element, mark or tab stop of ours is there for
 * a sender's rule to reach, and no "!important" of the sender's stands over it. {@link unfit} takes it all back before
 * the next reading.
 */

/** No letter is shrunk past this, nor running text under {@link READABLE_PX}. */
export const NARROW_FLOOR = 0.75;
const READABLE_PX = 12;
/** A text this long is read as a sentence; a shorter one is a label or a figure. */
const RUNNING_CHARS = 20;

type Style = Readonly<Record<string, string>>;
const RELEASED: Style = { width: "auto", "min-width": "0", "max-width": "100%" };
const RELEASED_TABLE: Style = { ...RELEASED, width: "100%", "table-layout": "auto" };
/** Its width asks nothing of the cell it may stand in; it scrolls sideways alone, by finger, wheel and the arrow keys. */
const PANNED: Style = {
  display: "block",
  "box-sizing": "border-box",
  width: "0",
  "min-width": "100%",
  "max-width": "none",
  "overflow-x": "auto",
  "overflow-y": "hidden",
  "overscroll-behavior-x": "contain",
  "touch-action": "auto",
  "outline-offset": "-2px",
};
/** A table scrolls as the box around its own rows, as high as they are: a height written on it would cut them. */
const PANNED_TABLE: Style = { ...PANNED, height: "auto", "max-height": "none" };

/** What a box wears of ours over its sender's style, and the whole as it was written. */
interface Dress {
  sender: string | null;
  ours: Style;
  whole: string;
}
const dressed = new WeakMap<Document, Map<HTMLElement, Dress>>();

/** The properties a style's text sets. */
function read(doc: Document, text: string): CSSStyleDeclaration {
  const blank = doc.createElement("i");
  blank.setAttribute("style", text);
  return blank.style;
}

/** Writes ours after the sender's own words, which stay letter for letter: rules may be looking for them. */
function wear(el: HTMLElement, dress: Dress): void {
  const { sender, ours } = dress;
  const written = Object.entries(ours).map(([name, value]) => `${name}:${value} !important`).join(";");
  el.setAttribute("style", sender ? `${sender};${written}` : written);
  if (sender) {
    // A comment or a string left open in the sender's words swallows what follows it.
    const asked = read(el.ownerDocument, written);
    for (const name of Object.keys(ours))
      if (el.style.getPropertyValue(name) !== asked.getPropertyValue(name))
        el.style.setProperty(name, asked.getPropertyValue(name), "important");
  }
  dress.whole = el.getAttribute("style")!;
}

function put(el: HTMLElement, style: Style): void {
  const doc = el.ownerDocument;
  const all = dressed.get(doc) ?? new Map<HTMLElement, Dress>();
  dressed.set(doc, all);
  const dress = all.get(el) ?? { sender: el.getAttribute("style"), ours: {}, whole: "" };
  all.set(el, dress);
  dress.ours = { ...dress.ours, ...style };
  wear(el, dress);
}

/** Gives a box another style of its sender's, a picture's address come in: ours stays on top. */
export function restyle(el: HTMLElement, sender: string): void {
  const dress = dressed.get(el.ownerDocument)?.get(el);
  if (!dress) return el.setAttribute("style", sender);
  dress.sender = sender;
  wear(el, dress);
}

/** Takes back what the last reading set: the letter stands again as its sender wrote it. */
export function unfit(doc: Document): void {
  for (const [el, { sender, ours, whole }] of dressed.get(doc) ?? []) {
    if (el.getAttribute("style") === whole) {
      if (sender === null) el.removeAttribute("style");
      else el.setAttribute("style", sender);
      continue;
    }
    // Somebody wrote into it since, the dark colours say: that stays, and ours alone goes.
    const was = read(doc, sender ?? "");
    for (const name of Object.keys(ours))
      el.style.setProperty(name, was.getPropertyValue(name), was.getPropertyPriority(name));
  }
  dressed.delete(doc);
}

/** The share of its size the letter may be shrunk to: never under the floor, nor its sentences under 12 px. */
function textFloor(doc: Document): number {
  const texts = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  const sizes = new Set<number>();
  const seen = new Set<Element>();
  for (let node = texts.nextNode(); node; node = texts.nextNode()) {
    const el = node.parentElement;
    if (!el || seen.has(el) || (node.nodeValue ?? "").trim().length < RUNNING_CHARS) continue;
    seen.add(el);
    sizes.add(Number.parseFloat(doc.defaultView?.getComputedStyle(el).fontSize ?? "") || READABLE_PX);
  }
  return Math.max(NARROW_FLOOR, ...[...sizes].map((size) => Math.min(1, READABLE_PX / size)));
}

/** Every box wider than `limit` gives up its fixed width. */
function release(widths: Map<HTMLElement, number>, limit: number): void {
  for (const [el, width] of widths) {
    if (width <= limit) continue;
    put(el, el.tagName === "TABLE" ? RELEASED_TABLE : RELEASED);
    widths.delete(el);
  }
}

/**
 * A picture that lost width while its sender wrote its height is as much lower. One without a written height takes it
 * from the picture itself, whenever that arrives.
 */
function shapePictures(shapes: ReadonlyMap<HTMLImageElement, readonly [number, number]>): void {
  const shrunk = [...shapes].filter(([img, [width]]) => img.offsetWidth < width);
  for (const [img, [width, height]] of shrunk) {
    if (!img.hasAttribute("height") && !img.style.height) continue;
    put(img, { height: "auto", "min-height": "0", "aspect-ratio": `${width} / ${height}` });
  }
}

/** Those that hold no other of them. They come in the letter's order, where what a box holds follows right after it. */
const innermost = (boxes: readonly HTMLElement[]) =>
  boxes.filter((el, i) => i + 1 === boxes.length || !el.contains(boxes[i + 1]!));

/** The innermost boxes no width makes fit: each scrolls sideways by itself. */
function panWide(doc: Document, room: number): void {
  const tables = [...doc.querySelectorAll("table")];
  const aroundTables = new Set<Element>();
  for (const table of tables)
    for (let el = table.parentElement; el && !aroundTables.has(el); el = el.parentElement) aroundTables.add(el);
  const grids = innermost(tables.filter((table) => table.offsetWidth > room));
  const boxes = innermost(
    [...doc.body.querySelectorAll<HTMLElement>("div,p,pre,center,blockquote,h1,h2,h3,h4,ul,ol")].filter(
      (el) => !aroundTables.has(el) && el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1,
    ),
  );
  const panned = new Set<Element | null>(grids);
  const inGrid = (el: Element) => {
    let table = el.closest("table");
    while (table && !panned.has(table)) table = table.parentElement?.closest("table") ?? null;
    return table !== null;
  };
  for (const table of grids) put(table, PANNED_TABLE);
  for (const el of boxes) if (!inGrid(el)) put(el, PANNED);
}

/**
 * Lays the letter out in `column` and answers the scale it is then drawn at: 1 almost always. Called with the letter as
 * its sender wrote it and wider than the column.
 */
export function fitNarrow(doc: Document, column: number): number {
  const root = doc.documentElement;
  const widths = new Map(
    [...doc.body.querySelectorAll<HTMLElement>("*")].flatMap((el) =>
      el.tagName !== "IMG" && el.offsetWidth ? [[el, el.offsetWidth] as const] : [],
    ),
  );
  const shapes = new Map(
    [...doc.images].flatMap((img) =>
      img.offsetWidth && img.offsetHeight ? [[img, [img.offsetWidth, img.offsetHeight] as const] as const] : [],
    ),
  );
  put(doc.body, { width: "auto", "min-width": "0" });
  for (const img of doc.images) put(img, { "max-width": "100%", "min-width": "0" });
  for (const limit of [column, column / 2, 0]) {
    release(widths, limit);
    if (root.scrollWidth <= column) break;
  }
  shapePictures(shapes);
  if (root.scrollWidth <= column) return 1;
  const scale = column / root.scrollWidth;
  if (scale >= textFloor(doc)) return scale;
  const style = doc.defaultView?.getComputedStyle(doc.body);
  const inset = Number.parseFloat(style?.paddingLeft ?? "") + Number.parseFloat(style?.paddingRight ?? "");
  panWide(doc, column - (inset || 0));
  return 1;
}

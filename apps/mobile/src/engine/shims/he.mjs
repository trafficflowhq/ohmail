/**
 * `he` as mailparser calls it: `encode`, plain or with named references. The library carries every entity name twice more
 * than this artifact needs (about 90 KB); the names are read out of the tree `entities` decodes with, at the first
 * text that asks for one. The bundle test compares every name and a set of texts with the real library.
 */
import { htmlDecodeTree } from "entities/decode";

/** Every name in the tree that ends with a semicolon and its text. The layout is `entities`' `internal/bin-trie-flags.js`. */
function* names(tree, at, name) {
  const node = tree[at];
  const length = node >> 14;
  const flag = (node & 0x2000) !== 0;
  const branches = (node & 0x1f80) >> 7;
  const first = node & 0x7f;
  const letter = (code) => name + String.fromCharCode(code);
  if (length === 0 && flag) {
    let run = letter(first);
    for (let i = 0; i < branches - 1; i++) {
      run += String.fromCharCode((tree[at + 1 + (i >> 1)] >> (i % 2 === 0 ? 0 : 8)) & 0xff);
    }
    yield* names(tree, at + 1 + (branches >> 1), run);
    return;
  }
  if (length !== 0 && (flag || name.endsWith(";"))) {
    const text = length === 1 ? [node & 0x1fff] : [...tree.subarray(at + 1, at + length)];
    yield [name.replace(";", ""), String.fromCodePoint(...text)];
  }
  if (length === 1) return; // the value fills the node, which has no branches
  const next = at + Math.max(1, length);
  if (branches === 0) {
    if (first !== 0) yield* names(tree, next, letter(first));
  } else if (first !== 0) {
    for (let i = 0; i < branches; i++) if (tree[next + i] !== 0) yield* names(tree, tree[next + i] - 1, letter(first + i));
  } else {
    const slots = (branches + 1) >> 1;
    for (let i = 0; i < branches; i++) {
      yield* names(tree, tree[next + slots + i], letter((tree[next + (i >> 1)] >> (i % 2 === 0 ? 0 : 8)) & 0xff));
    }
  }
}

/** `he`'s choice between the names of one text: the shortest, then by letter, a small one before its capital. */
const before = (a, b) => {
  if (a.length !== b.length) return a.length < b.length;
  const [x, y] = [a.toLowerCase(), b.toLowerCase()];
  return x === y ? a > b : x < y;
};

let known = null;
function nameTable() {
  if (known !== null) return known;
  const byText = new Map();
  for (const [name, text] of names(htmlDecodeTree, 0, "")) {
    const had = byText.get(text);
    if (had === undefined || before(name, had)) byText.set(text, name);
  }
  byText.set("\u2254", "colone"); // the one name `he` chooses otherwise
  // What a pass over the text replaces: the pairs before the single characters they begin with, no plain ASCII.
  const wide = [...byText.keys()].filter((text) => /[^\0-\x7f]/.test(text));
  const pairs = wide.filter((text) => text.length > 1);
  known = { byText, pattern: new RegExp(`${pairs.join("|")}|[${wide.filter((text) => text.length === 1).join("")}]`, "g") };
  return known;
}

const hex = (code) => `&#x${code.toString(16).toUpperCase()};`;

export function encode(value, options) {
  let text = value;
  if (options?.useNamedReferences === true) {
    const { byText, pattern } = nameTable();
    const named = (match) => `&${byText.get(match)};`;
    text = text
      .replace(/["&'<>`]/g, named)
      .replace(/&gt;\u20D2/g, "&nvgt;")
      .replace(/&lt;\u20D2/g, "&nvlt;")
      .replace(pattern, named);
  } else {
    text = text.replace(/["&'<>`]/g, (match) => hex(match.charCodeAt(0)));
  }
  return text
    .replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, (pair) => hex(pair.codePointAt(0)))
    .replace(/[\x01-\t\x0B\f\x0E-\x1F\x7F\x81\x8D\x8F\x90\x9D\xA0-\uFFFF]/g, (match) => hex(match.charCodeAt(0)));
}

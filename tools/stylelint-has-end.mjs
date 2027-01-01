// A RULE BEHIND `:has()` NAMES WHAT IT STYLES. Chromium keeps one list for the whole page of what stands behind a
// `:has()`. One rule that ends in "any child" (`.row:has(> .mark) > *`) puts everything on it: from then on each
// change below an element some `:has()` looks at works out the style of the whole page again. Seven of these made one
// press on Reply five times as slow. End such a rule in a class, or let the component say its state in an attribute.
import stylelint from "stylelint";

export const HAS_END = "ohmail/has-names-its-end";

const messages = stylelint.utils.ruleMessages(HAS_END, {
  rejected: (selector) => `"${selector}" looks through :has() and ends in anything; end it in a class`,
});

/** A selector's parts at a separator of its own level: what stands in brackets stays whole. */
function split(selector, separators) {
  const parts = [""];
  let depth = 0;
  for (const c of selector) {
    if (c === "(" || c === "[") depth += 1;
    if (c === ")" || c === "]") depth -= 1;
    if (depth === 0 && separators.includes(c)) parts.push("");
    else parts[parts.length - 1] += c;
  }
  return parts.map((part) => part.trim()).filter(Boolean);
}
const listed = (selector) => split(selector, ",");
const steps = (selector) => split(selector.replace(/\s+/g, " "), " >~+");

/** A part's own words and its functions apart: `.a:is(.b, .c):not(.d)` is `.a`, `is` and `not`. */
function readPart(part) {
  let own = "";
  const functions = [];
  for (let at = 0; at < part.length; at += 1) {
    const call = /^::?([a-z-]+)\(/i.exec(part.slice(at));
    if (!call) {
      own += part[at];
      continue;
    }
    let depth = 0;
    let end = at + call[0].length - 1;
    do {
      if (part[end] === "(") depth += 1;
      if (part[end] === ")") depth -= 1;
      end += 1;
    } while (depth > 0 && end < part.length);
    functions.push({ name: call[1].toLowerCase(), inside: part.slice(at + call[0].length, end - 1) });
    at = end - 1;
  }
  return { own, functions };
}

/** Whether every element a part matches carries a class, an attribute, an id or an element name the part says. */
function named(part) {
  const { own, functions } = readPart(part);
  if (/[.#[]/.test(own) || /^[a-z]/i.test(own)) return true;
  return functions.some(
    ({ name, inside }) =>
      ["is", "where"].includes(name) && listed(inside).every((one) => named(steps(one).at(-1) ?? "")),
  );
}

function endsInAnything(selector) {
  const parts = steps(selector);
  const last = parts.at(-1) ?? "";
  if (named(last)) return false;
  const first = parts.findIndex((part) => /:has\(/i.test(part));
  if (first !== -1 && first < parts.length - 1) return true;
  // The same rule written inside a choice: `:is(.row:has(.mark) > *, .word)`.
  return readPart(last).functions.some(
    ({ name, inside }) => ["is", "where"].includes(name) && listed(inside).some(endsInAnything),
  );
}

/** A nested rule's selectors as the browser reads them. */
function whole(rule) {
  const own = listed(rule.selector);
  let up = rule.parent;
  while (up && up.type !== "rule") up = up.parent;
  if (!up) return own;
  return whole(up).flatMap((outer) =>
    own.map((inner) => (inner.includes("&") ? inner.replaceAll("&", outer) : `${outer} ${inner}`)),
  );
}

/** Whether a rule sets anything itself: one that only holds nested rules reaches no element. */
const sets = (node) =>
  (node.nodes ?? []).some((child) => child.type === "decl" || (child.type === "atrule" && sets(child)));

/** Print has no presses, and only engines that do not work this way lack `scrollbar-color`. */
function apart(rule) {
  for (let up = rule.parent; up; up = up.parent) {
    if (up.type !== "atrule") continue;
    if (up.name === "media" && up.params === "print") return true;
    if (up.name === "supports" && up.params.startsWith("not (scrollbar-color")) return true;
  }
  return false;
}

const check = (on) => (root, result) => {
  if (!on) return;
  root.walkRules((rule) => {
    if (!rule.selector || !sets(rule) || apart(rule)) return;
    const found = whole(rule).find(endsInAnything);
    if (found === undefined) return;
    stylelint.utils.report({
      ruleName: HAS_END,
      result,
      node: rule,
      word: rule.selector,
      message: messages.rejected(found.replace(/\s+/g, " ")),
    });
  });
};
check.ruleName = HAS_END;
check.messages = messages;
check.meta = { url: "tools/README.md" };

export default stylelint.createPlugin(HAS_END, check);

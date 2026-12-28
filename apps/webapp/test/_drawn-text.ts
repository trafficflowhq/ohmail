/** A node's words as drawn: a marked subject is also said whole beside its fragments, for a screen reader alone. */
export function drawnText(node: Element): string {
  const drawn = node.cloneNode(true) as Element;
  for (const said of drawn.querySelectorAll(".oh-vh")) said.remove();
  return drawn.textContent ?? "";
}

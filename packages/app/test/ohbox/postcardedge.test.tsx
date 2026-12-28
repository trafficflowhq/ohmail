/** @vitest-environment jsdom */
import { describe, expect, it } from "vitest";
import { takeSavedOhbox } from "../../src/ohbox/SavedOhbox.js";

const smile = String.fromCharCode(0xd83d, 0xde42);

function rect(top: number, bottom: number): DOMRect {
  return { top, bottom, height: bottom - top, left: 0, right: 0, width: 0, x: 0, y: top, toJSON: () => ({}) };
}

function paintScroller(): HTMLDivElement {
  const scroller = document.createElement("div");
  Object.defineProperty(scroller, "clientHeight", { value: 600 });
  scroller.getBoundingClientRect = () => rect(0, 0);
  const list = document.createElement("div");
  list.className = "oh-rows";
  list.setAttribute("aria-label", `${"a".repeat(99)}${smile}`);
  const row = document.createElement("div");
  row.className = "oh-row";
  row.dataset.id = "m";
  row.getBoundingClientRect = () => rect(10, 60);
  const fields: Record<string, string> = {
    who: "w",
    subject: `${"b".repeat(319)}${smile}`,
    preview: `${"c".repeat(318)}${smile}`,
    when: "Today",
  };
  for (const [field, text] of Object.entries(fields)) {
    const span = document.createElement("span");
    span.className = `oh-row-${field}`;
    span.textContent = text;
    row.appendChild(span);
  }
  list.appendChild(row);
  scroller.appendChild(list);
  return scroller;
}

function firstGroup() {
  const saved = takeSavedOhbox(paintScroller());
  if (!saved) throw new Error("no snapshot");
  const group = saved.groups[0];
  if (!group) throw new Error("no group");
  return group;
}

describe("a saved desktop snapshot never keeps a half emoji", () => {
  it("cuts a lone half from the group label and the subject", () => {
    const group = firstGroup();
    expect(group.label).toBe("a".repeat(99));
    const row = group.rows[0];
    if (!row) throw new Error("no row");
    expect(row.subject).toBe("b".repeat(319));
  });

  it("keeps a whole emoji when the cut lands after the pair", () => {
    const group = firstGroup();
    const row = group.rows[0];
    if (!row) throw new Error("no row");
    expect(row.preview).toBe(`${"c".repeat(318)}${smile}`);
  });
});

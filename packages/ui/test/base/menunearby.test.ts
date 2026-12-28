/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { repairMenuFocus } from "../../src/base/Overlays/menu-keys.js";

let box: HTMLDivElement;

function buildMenu(labels: readonly string[]): Record<string, HTMLButtonElement> {
  box = document.createElement("div");
  box.setAttribute("role", "menu");
  const rows: Record<string, HTMLButtonElement> = {};
  for (const label of labels) {
    const row = document.createElement("button");
    row.setAttribute("role", "menuitem");
    row.textContent = label;
    rows[label] = row;
    box.append(row);
  }
  document.body.append(box);
  return rows;
}

afterEach(() => {
  box.remove();
});

describe("A disabled row steps focus to its neighbour", () => {
  it("moves to the row before when the held row became disabled", () => {
    const rows = buildMenu(["Today", "Search", "Check"]);
    const check = rows["Check"];
    check.focus();
    check.disabled = true;
    const close = vi.fn();
    repairMenuFocus(box, check, close);
    expect(box.ownerDocument.activeElement).toBe(rows["Search"]);
    expect(close).not.toHaveBeenCalled();
  });

  it("moves to the row after when a neighbour follows the disabled row", () => {
    const rows = buildMenu(["Today", "Check", "Next"]);
    const check = rows["Check"];
    check.focus();
    check.disabled = true;
    const close = vi.fn();
    repairMenuFocus(box, check, close);
    expect(box.ownerDocument.activeElement).toBe(rows["Next"]);
    expect(close).not.toHaveBeenCalled();
  });

  it("keeps focus on a held row that is still enabled", () => {
    const rows = buildMenu(["Today", "Search", "Check"]);
    const check = rows["Check"];
    check.focus();
    const close = vi.fn();
    repairMenuFocus(box, check, close);
    expect(box.ownerDocument.activeElement).toBe(check);
    expect(close).not.toHaveBeenCalled();
  });
});

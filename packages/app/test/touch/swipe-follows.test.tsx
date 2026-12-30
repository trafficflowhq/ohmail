/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Row } from "@ohmail/ui/mail";
import { createListTouch } from "../../src/touch/list-touch.js";
import { NONE } from "../../src/host/index.js";
import { pointer } from "./touch-world.js";

/*
 * A row under the finger follows the finger: past the point where its verb is ready it keeps moving, and the pull is
 * eased once, by the row itself. The list's layer hands the row the finger's own travel.
 */

const letter = {
  who: "Cedar Press",
  address: "press@makers.example",
  people: [{ name: "Cedar Press", address: "press@makers.example" }],
  subject: "The weekly note",
  preview: "It is on the way.",
  when: "08:47",
};
const sides = {
  right: { label: "Done", icon: "check" as const },
  left: { label: "Later", icon: "later" as const },
};

let detach: (() => void) | null = null;
afterEach(() => {
  detach?.();
  detach = null;
  cleanup();
  document.body.innerHTML = "";
});

/** A list with one swiped row, and how far the row is drawn by a finger that goes across by `across`. */
function drawnBy(across: number): number {
  const scroller = document.createElement("div");
  const row = document.createElement("div");
  row.dataset.id = "a";
  scroller.append(row);
  document.body.append(scroller);
  const store = createListTouch();
  store.sides("a", {
    right: { label: "Done", icon: "check", press: vi.fn() },
    left: { label: "Later", icon: "later", press: vi.fn() },
  });
  detach = store.attach(scroller, () => ({ off: false, pull: NONE }), { swipe: true, pull: false });
  row.dispatchEvent(pointer("pointerdown", { x: 100, y: 40 }, "touch", 1));
  scroller.dispatchEvent(pointer("pointermove", { x: 100 + across, y: 40 }, "touch", 1));
  render(<Row {...letter} swipe={{ ...sides, pulled: store.pulledOf("a") }} />);
  const transform = screen.getByRole("button", { name: /Cedar Press/ }).style.transform;
  return Math.abs(Number.parseFloat(transform.replace("translateX(", "").replace("px)", "")));
}

describe("a row past the point where its verb is ready", () => {
  it.each([200, -200])("a finger across by %i px draws the row well past where its verb fires", (across) => {
    expect(drawnBy(across), "the row stands well away from its place").toBeGreaterThanOrEqual(88);
  });
});

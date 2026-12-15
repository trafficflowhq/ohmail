/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { at, msg, ohbox, PHONE } from "./ohbox-world.js";
import { wideWindow } from "./setup.js";

beforeEach(wideWindow);
afterEach(cleanup);

for (const phone of [false, true]) {
  it(`presses the current list callbacks without changing the row drawing (phone: ${phone})`, () => {
    const earlierSelect = vi.fn();
    const currentSelect = vi.fn();
    const earlierEnter = vi.fn();
    const currentEnter = vi.fn();
    const world = ohbox(
      {
        newForYou: [msg({ id: "one", date: at(9, 5) }), msg({ id: "two", date: at(8, 5) })],
        selectedId: "one",
        columnHidden: () => phone,
        onSelect: earlierSelect,
        onEnterReader: earlierEnter,
      },
      phone ? { plan: PHONE } : {},
    );
    const target = screen
      .getAllByRole("button")
      .filter((button) => button.matches(".oh-row-open"))
      .map((button) => button.parentElement!)
      .find((row) => row.dataset.id === "two")!;
    world.again({ onSelect: currentSelect, onEnterReader: currentEnter });
    fireEvent.click(target);
    expect([earlierSelect.mock.calls.length, currentSelect.mock.calls.length]).toEqual([0, 1]);
    if (phone) expect([earlierEnter.mock.calls.length, currentEnter.mock.calls.length]).toEqual([0, 1]);
  });
}

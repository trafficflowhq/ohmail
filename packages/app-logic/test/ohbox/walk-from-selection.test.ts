/** @vitest-environment jsdom */
import { describe, expect, it, vi } from "vitest";
import type { StagedCursor } from "../../src/ohbox/staged-cursor.js";
import { walkSteps } from "../../src/ohbox/walk.js";

/*
 * A refresh while a step is held can drop the row the cursor was staged on. The step then walks on from where the
 * selection stands, not from the far edge the missing row reads as.
 */

const order = ["a", "b", "c", "d"];

function world(pending: string | null) {
  const rowIndexOf = vi.fn((id: string | null) => (id === null ? -1 : order.indexOf(id)));
  const stage = vi.fn();
  const steps = walkSteps({
    order,
    at: 1,
    t: (key: string) => key,
    selectByUser: () => {},
    setLandedOn: () => {},
    staged: { read: () => pending, stage } as unknown as StagedCursor,
    rowIndexOf,
  });
  return { rowIndexOf, stage, steps };
}

describe("a step from another row onto the one that is open already", () => {
  it.each([
    { open: "drawn", drawn: order },
    { open: "not drawn", drawn: ["a"] },
  ])(
    "goes on from there with the next step, the open row $open, and leaves the keyboard where it is",
    ({ drawn }) => {
      const scroller = document.createElement("div");
      scroller.innerHTML = drawn
        .map(
          (id) =>
            `<div class="oh-row-slot"><div class="oh-row" data-id="${id}"><button class="oh-row-open"></button></div><button class="oh-row-verb" aria-expanded="true"></button></div>`,
        )
        .join("");
      document.body.append(scroller);
      const landed: string[] = [];
      const steps = walkSteps({
        order,
        at: 1,
        t: (key: string) => key,
        selectByUser: (id) => landed.push(id),
        setLandedOn: () => {},
        rowIndexOf: (id) => (id === null ? -1 : order.indexOf(id)),
        listScrollerRef: { current: scroller },
      });
      const button = scroller.querySelector<HTMLElement>(".oh-row-verb")!;
      button.focus();
      steps.stepDown.run();
      expect(document.activeElement).toBe(button);
      steps.stepDown.run();
      expect(landed).toEqual(["b", "c"]);
      scroller.remove();
    },
  );
});

describe("a held step whose pending row left the list", () => {
  it("a step down walks on from the selection and looks the row up once", () => {
    const w = world("lost");
    w.steps.stepDown.run();
    expect(w.stage).toHaveBeenCalledTimes(1);
    expect(w.stage).toHaveBeenCalledWith("c", expect.any(Function), 1);
    expect(w.rowIndexOf).toHaveBeenCalledTimes(1);
  });

  it("a step up walks on from the selection and looks the row up once", () => {
    const w = world("lost");
    w.steps.stepUp.run();
    expect(w.stage).toHaveBeenCalledTimes(1);
    expect(w.stage).toHaveBeenCalledWith("a", expect.any(Function), -1);
    expect(w.rowIndexOf).toHaveBeenCalledTimes(1);
  });

  it("a pending row still on the list is walked on from", () => {
    const w = world("c");
    w.steps.stepDown.run();
    expect(w.stage).toHaveBeenCalledTimes(1);
    expect(w.stage).toHaveBeenCalledWith("d", expect.any(Function), 1);
    expect(w.rowIndexOf).toHaveBeenCalledTimes(1);
  });
});

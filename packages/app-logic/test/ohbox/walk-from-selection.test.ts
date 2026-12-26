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

/** @vitest-environment jsdom */
import { beforeEach, describe, expect, it } from "vitest";
import type { CursorStaging } from "../../src/ohbox/index.js";
import { at, mount, msg, wide, type Harness } from "./harness.js";

/*
 * When a refresh takes away the row the cursor stands on before the paint that would open it, the waiting
 * selection is dropped: a vanished row is never opened.
 */

/** A page whose frames are painted when the test says so: one callback waits in the holder. */
function page(): { staging: CursorStaging; holder: { run: (() => void) | null } } {
  const holder: { run: (() => void) | null } = { run: null };
  const afterPaint = (run: () => void): (() => void) => {
    holder.run = run;
    return () => {
      holder.run = null;
    };
  };
  return {
    staging: {
      afterPaint,
      after: (_ms, run) => afterPaint(run),
      now: (run) => run(),
    },
    holder,
  };
}

const rows = [msg({ id: "a", date: at(11) }), msg({ id: "b", date: at(10) }), msg({ id: "c", date: at(9) })];

describe("the cursor before a refresh", () => {
  beforeEach(() => {
    wide();
  });

  it("a step whose row the refresh takes away is dropped before the paint opens it", async () => {
    const p = page();
    const h = await mount({ newForYou: rows, selectedId: "a", cursorStaging: p.staging });
    try {
      await h.run(() => h.model.stepDown.run());
      expect(h.model.staged.read()).toBe("b");
      await h.publish({ newForYou: [rows[0]!, rows[2]!] });
      expect(p.holder.run, "the waiting paint is called off before any frame runs").toBeNull();
      await h.run(() => p.holder.run?.());
      expect(h.model.staged.read()).toBeNull();
      expect(h.calls.selected).toEqual([]);
    } finally {
      await h.unmount();
    }
  });

  it("a step whose row the refresh keeps stays staged and selects on the paint", async () => {
    const p = page();
    const h = await mount({ newForYou: rows, selectedId: "a", cursorStaging: p.staging });
    try {
      await h.run(() => h.model.stepDown.run());
      await h.publish({ newForYou: [rows[0]!, rows[1]!] });
      expect(h.model.staged.read()).toBe("b");
      await h.run(() => p.holder.run?.());
      expect(h.calls.selected).toEqual(["b"]);
      expect(h.model.staged.read()).toBeNull();
    } finally {
      await h.unmount();
    }
  });
});

/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HELD_REST_MS, type CursorStaging } from "../../src/ohbox/index.js";
import { at, mount, msg, wide, type Harness } from "./harness.js";

/*
 * THE CURSOR FIRST, THE LETTER AFTER: a step of the keys or a press on a row moves the row's paint at once, and the
 * selection (the address, the reader, the read state) follows once that paint is on the screen. Steps taken before
 * then walk on from the cursor and select only the row they end on.
 */

/** A page whose frames are painted when the test says so. */
function page() {
  let frames: Array<() => void> = [];
  let timers: Array<{ ms: number; run: () => void }> = [];
  const staging: CursorStaging = {
    afterPaint(run) {
      frames.push(run);
      return () => {
        frames = frames.filter((f) => f !== run);
      };
    },
    after(ms, run) {
      const timer = { ms, run };
      timers.push(timer);
      return () => {
        timers = timers.filter((t) => t !== timer);
      };
    },
    now: (run) => run(),
  };
  return {
    staging,
    paint() {
      const due = frames;
      frames = [];
      for (const run of due) run();
    },
    rest() {
      const due = timers;
      timers = [];
      for (const timer of due) timer.run();
    },
    waiting: () => ({ frames: frames.length, timers: timers.map((t) => t.ms) }),
  };
}

let ohbox: Harness | null = null;
beforeEach(() => {
  wide();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.setSystemTime(new Date(at(12)));
});
afterEach(async () => {
  await ohbox?.unmount();
  ohbox = null;
  vi.useRealTimers();
});

const rows = () => [
  msg({ id: "a", date: at(10) }),
  msg({ id: "b", date: at(9) }),
  msg({ id: "c", date: at(8) }),
  msg({ id: "d", date: at(7) }),
];

async function walkFrom(id: string) {
  const p = page();
  ohbox = await mount({ newForYou: rows(), cursorStaging: p.staging });
  await ohbox.publish({ selectedId: id });
  ohbox.calls.selected.length = 0;
  return p;
}

describe("the cursor first, the letter after", () => {
  it("a step shows the next row at once and selects it only after that frame is painted", async () => {
    const p = await walkFrom("a");
    await ohbox!.run(() => ohbox!.model.stepDown.run());
    expect(ohbox!.model.staged.read()).toBe("b");
    expect(ohbox!.calls.selected).toEqual([]);
    await ohbox!.run(() => p.paint());
    expect(ohbox!.calls.selected).toEqual(["b"]);
    expect(ohbox!.model.staged.read()).toBeNull();
  });

  it("steps taken before the paint walk on from the cursor and select only the row they end on", async () => {
    const p = await walkFrom("a");
    await ohbox!.run(() => ohbox!.model.stepDown.run());
    await ohbox!.run(() => ohbox!.model.stepDown.run());
    expect(ohbox!.model.staged.read()).toBe("c");
    expect(p.waiting().frames).toBe(1);
    await ohbox!.run(() => p.paint());
    expect(ohbox!.calls.selected).toEqual(["c"]);
  });

  it("any other key settles the waiting step before it acts", async () => {
    await walkFrom("a");
    await ohbox!.run(() => ohbox!.model.stepDown.run());
    await ohbox!.run(() => ohbox!.model.staged.key(0, false));
    expect(ohbox!.calls.selected).toEqual(["b"]);
    expect(ohbox!.model.staged.read()).toBeNull();
  });

  it("a step the other way settles the waiting one first, so it walks back from the letter selected", async () => {
    await walkFrom("a");
    await ohbox!.run(() => ohbox!.model.stepDown.run());
    await ohbox!.run(() => ohbox!.model.staged.key(-1, false));
    expect(ohbox!.calls.selected).toEqual(["b"]);
  });

  it("a held key selects nothing while it repeats, and the row it rests on once let go", async () => {
    const p = await walkFrom("a");
    for (let i = 0; i < 2; i++) {
      await ohbox!.run(() => ohbox!.model.staged.key(1, true));
      await ohbox!.run(() => ohbox!.model.stepDown.run());
    }
    expect(ohbox!.model.staged.read()).toBe("c");
    expect(p.waiting()).toEqual({ frames: 0, timers: [HELD_REST_MS] });
    await ohbox!.run(() => p.paint());
    expect(ohbox!.calls.selected).toEqual([]);
    await ohbox!.run(() => ohbox!.model.staged.rest());
    await ohbox!.run(() => p.paint());
    expect(ohbox!.calls.selected).toEqual(["c"]);
  });

  it("reveals each staged row during a held walk before changing the letter", async () => {
    const p = await walkFrom("a");
    const list = document.createElement("div");
    Object.defineProperty(list, "clientHeight", { value: 80 });
    for (const [index, id] of ["a", "b", "c", "d"].entries()) {
      const row = document.createElement("div");
      row.dataset.id = id;
      row.getBoundingClientRect = () => new DOMRect(0, index * 40 - list.scrollTop, 200, 40);
      list.append(row);
    }
    ohbox!.model.listScrollerRef.current = list;
    try {
      for (const [id, top] of [
        ["b", 0],
        ["c", 40],
        ["d", 80],
      ] as const) {
        await ohbox!.run(() => {
          ohbox!.model.staged.key(1, true);
          ohbox!.model.stepDown.run();
        });
        expect(ohbox!.model.staged.read()).toBe(id);
        expect(list.scrollTop, `row ${id} stays in view`).toBe(top);
        expect(ohbox!.calls.selected).toEqual([]);
      }
      await ohbox!.run(() => {
        ohbox!.model.staged.rest();
        p.paint();
      });
      expect(ohbox!.calls.selected).toEqual(["d"]);
      expect(list.scrollTop).toBe(80);
    } finally {
      ohbox!.model.listScrollerRef.current = null;
    }
  });

  it("a press on another row paints it first and selects it after", async () => {
    const p = await walkFrom("a");
    await ohbox!.run(() => ohbox!.model.pressRow(ohbox!.model.groupedNew[2]!));
    expect(ohbox!.model.staged.read()).toBe("c");
    expect(ohbox!.calls.selected).toEqual([]);
    await ohbox!.run(() => p.paint());
    expect(ohbox!.calls.selected).toEqual(["c"]);
    expect(ohbox!.model.staged.read()).toBeNull();
  });

  it("a press by the keys on a row selects it at once", async () => {
    await walkFrom("a");
    await ohbox!.run(() => ohbox!.model.pressRow(ohbox!.model.groupedNew[2]!, true));
    expect(ohbox!.calls.selected).toEqual(["c"]);
  });

  it("a list let go drops the waiting step: nothing is selected after it is gone", async () => {
    const p = await walkFrom("a");
    await ohbox!.run(() => ohbox!.model.stepDown.run());
    await ohbox!.unmount();
    ohbox = null;
    p.paint();
    expect(p.waiting()).toEqual({ frames: 0, timers: [] });
  });

  it("without a page to stage on, a step selects at once, as before", async () => {
    ohbox = await mount({ newForYou: rows() });
    await ohbox.publish({ selectedId: "a" });
    ohbox.calls.selected.length = 0;
    await ohbox.run(() => ohbox!.model.stepDown.run());
    expect(ohbox.calls.selected).toEqual(["b"]);
  });
});

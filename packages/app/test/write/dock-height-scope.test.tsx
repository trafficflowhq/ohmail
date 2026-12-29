/** @vitest-environment jsdom */
/**
 * THE DOCK HEIGHT'S SCOPE: measuring the dock writes its height for the jump button alone. The variable is written
 * on the foot only, after the dock, the conversation and the text have all been read: writing it on the whole sheet
 * restyles every letter, and writing before the body is read costs a second layout pass over them.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { useDock } from "../../src/write/dock/use-dock.js";

const HEIGHT = "--oh-sheet-dock-h";

interface Sizes {
  pane: number;
  body: number;
  text: number;
  dock: number;
}

interface Watched {
  sheet: HTMLDivElement;
  composer: HTMLElement;
  foot: HTMLDivElement | undefined;
  sizes: Sizes;
  /** Every write of the height variable, on its target. */
  writes: { to: string; value: string }[];
  /** One mark per measure: "body" for a conversation read, the target for a write. */
  events: string[];
  /** Conversation reads that came after a write inside the same measure. */
  afterWrite: number;
}

function column(foot: boolean): Watched {
  const sheet = document.createElement("div");
  sheet.className = "oh-sheet";
  sheet.dataset.kind = "reading";
  const body = document.createElement("div");
  body.className = "oh-sheet-body";
  for (let i = 0; i < 50; i++) {
    const letter = document.createElement("article");
    letter.className = "oh-letter";
    body.append(letter);
  }
  const dock = document.createElement("div");
  dock.className = "oh-sheet-dock";
  const composer = document.createElement("div");
  composer.className = "oh-dock-composer";
  const scroll = document.createElement("div");
  scroll.className = "oh-composer-scroll";
  scroll.style.lineHeight = "27px";
  composer.append(scroll);
  dock.append(composer);
  sheet.append(body, dock);
  const panel = document.createElement("div");
  panel.className = "oh-sheet-foot";
  panel.append(document.createElement("button"));
  if (foot) sheet.append(panel);
  document.body.append(sheet);

  const sizes: Sizes = { pane: 800, body: 600, text: 150, dock: 200 };
  const writes: { to: string; value: string }[] = [];
  const events: string[] = [];
  const count = { afterWrite: 0 };
  let sincePane = 0;
  Object.defineProperty(sheet, "clientHeight", {
    get: () => {
      // Every measure starts here; a write before this read belongs to the previous one.
      sincePane = 0;
      return sizes.pane;
    },
  });
  Object.defineProperty(body, "clientHeight", {
    get: () => {
      events.push("body");
      if (sincePane > 0) count.afterWrite += 1;
      return sizes.body;
    },
  });
  Object.defineProperty(scroll, "clientHeight", { get: () => sizes.text });
  Object.defineProperty(dock, "offsetHeight", { get: () => sizes.dock });
  const watch = (to: string, el: HTMLElement): void => {
    const set = el.style.setProperty.bind(el.style);
    vi.spyOn(el.style, "setProperty").mockImplementation((name, value) => {
      set(name, value);
      if (name === HEIGHT) {
        sincePane += 1;
        events.push(to);
        writes.push({ to, value });
      }
    });
  };
  watch("sheet", sheet);
  if (foot) watch("foot", panel);
  return {
    sheet,
    composer,
    foot: foot ? panel : undefined,
    sizes,
    writes,
    events,
    get afterWrite() {
      return count.afterWrite;
    },
  };
}

function mount(composer: HTMLElement): void {
  const ref = { current: composer };
  render(<Probe target={ref} />);
}

function Probe({ target }: { target: { current: HTMLElement | null } }) {
  useDock(target, false, false, false);
  return null;
}

let notify: (() => void) | null = null;
let frames: FrameRequestCallback[] = [];

beforeEach(() => {
  notify = null;
  frames = [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        notify = callback;
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  );
  const win = window;
  win.requestAnimationFrame = (callback: FrameRequestCallback): number => {
    frames.push(callback);
    return frames.length;
  };
  win.cancelAnimationFrame = () => undefined;
});

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function resize(): void {
  notify?.();
  const due = frames.splice(0);
  for (const run of due) run(0);
}

describe("the dock height's scope", () => {
  it("writes the measured height on the foot alone, after the reads of the measure", () => {
    const w = column(true);
    mount(w.composer);
    expect(w.afterWrite, "a conversation read after a height write").toBe(0);
    expect(
      w.writes.filter((write) => write.to === "sheet"),
      "the height written on the whole sheet",
    ).toEqual([]);
    expect(w.events).toEqual(["body", "foot"]);
    expect(w.foot!.style.getPropertyValue(HEIGHT)).toBe("200px");
    // The composer keeps its room: six lines, a cap of 40 % of the column, the strip when expanded.
    expect(w.composer.style.getPropertyValue("--oh-dock-min")).toBe("6");
    expect(w.composer.style.getPropertyValue("--oh-dock-cap")).toBe("320px");
    expect(w.composer.style.getPropertyValue("--oh-dock-wide")).toBe("602px");
    expect(w.sheet.dataset.dock).toBe("full");
  });

  it("updates the foot on every resize, and the form on the sheet stays", () => {
    const w = column(true);
    mount(w.composer);
    w.sizes.dock = 180;
    resize();
    expect(w.afterWrite).toBe(0);
    expect(w.foot!.style.getPropertyValue(HEIGHT)).toBe("180px");
    expect(w.events).toEqual(["body", "foot", "body", "foot"]);

    w.sizes.pane = 400;
    resize();
    expect(w.sheet.dataset.dock).toBe("compact");
    w.sizes.pane = 640;
    resize();
    expect(w.sheet.dataset.dock).toBe("full");
    expect(w.afterWrite).toBe(0);
  });

  it("sizes the composer with no foot, and writes the height nowhere", () => {
    const w = column(false);
    mount(w.composer);
    expect(w.composer.style.getPropertyValue("--oh-dock-min")).toBe("6");
    expect(w.composer.style.getPropertyValue("--oh-dock-cap")).toBe("320px");
    expect(w.composer.style.getPropertyValue("--oh-dock-wide")).toBe("602px");
    expect(w.writes, "the height written with no foot to receive it").toEqual([]);
    expect(w.events).toEqual(["body"]);
    expect(w.sheet.dataset.dock).toBe("full");
  });
});

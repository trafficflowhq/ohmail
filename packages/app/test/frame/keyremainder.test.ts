/** @vitest-environment jsdom */
import { describe, expect, it } from "vitest";
import { watchKeyboardRoom } from "../../src/frame/keyboard-room.js";
import type { KeyboardReading, Signal } from "../../src/host/signals.js";

const cover = (root: HTMLElement) => root.style.getPropertyValue("--fr-keyboard-cover");
/** What a sheet, a menu or the new event's line stands above. */
const under = (root: HTMLElement) => root.style.getPropertyValue("--kb");

/** A fresh iframe window: 390 wide, no visual viewport, its animation frames played by hand. */
function world(before: (root: HTMLElement) => void = () => undefined) {
  const frame = document.createElement("iframe");
  document.body.appendChild(frame);
  const win = frame.contentWindow!;
  const doc = frame.contentDocument!;
  const size = (name: string, value: number) =>
    Object.defineProperty(win, name, { configurable: true, writable: true, value });
  size("innerWidth", 390);
  size("innerHeight", 844);
  const queued = new Map<number, FrameRequestCallback>();
  let asked = 0;
  const next = () => {
    const drawn = [...queued.values()];
    queued.clear();
    for (const draw of drawn) draw(0);
  };
  const put = (name: string, value: unknown) =>
    Object.defineProperty(win, name, { configurable: true, writable: true, value });
  put("requestAnimationFrame", (draw: FrameRequestCallback) => {
    queued.set(++asked, draw);
    return asked;
  });
  put("cancelAnimationFrame", (id: number) => queued.delete(id));
  const view = Object.assign(new win.EventTarget(), { height: 844, offsetTop: 0, scale: 1 });
  put("visualViewport", view);
  let native = 0;
  const keyboard: Signal<KeyboardReading | null> = {
    read: () => ({ height: native }),
    subscribe: () => () => undefined,
  };
  const input = doc.createElement("input");
  doc.body.appendChild(input);
  let shown = 0;
  input.scrollIntoView = () => void shown++;
  const root = doc.documentElement;
  before(root);
  const stop = watchKeyboardRoom(root, keyboard);
  input.focus();
  return {
    root,
    raise: (height: number) => {
      native = height;
    },
    resize: (width: number, height: number, seen = height, top = 0) => {
      size("innerWidth", width);
      size("innerHeight", height);
      Object.assign(view, { height: seen, offsetTop: top });
      win.dispatchEvent(new win.Event("resize"));
      next();
    },
    next,
    pinch: (scale: number) => {
      view.scale = scale;
      win.dispatchEvent(new win.Event("resize"));
      next();
    },
    /** The person scrolls the page around the field. */
    scroll: (top: number) => {
      doc.body.scrollTop = top;
    },
    /** How often the field being written was brought back into view. */
    shown: () => shown,
    stop: () => {
      stop();
      frame.remove();
    },
  };
}

describe("the keys stay above the search while the window shrinks in steps", () => {
  it("holds the leftover room when the browser only takes part of the keys", () => {
    const w = world();
    w.raise(344);
    w.resize(390, 844);
    expect(cover(w.root)).toBe("344px");
    w.resize(390, 684);
    expect(cover(w.root)).toBe("184px");
    w.resize(390, 500);
    expect(cover(w.root)).toBe("0px");
    w.resize(390, 844);
    expect(cover(w.root)).toBe("344px");
    w.stop();
  });

  it("lifts a sheet by the keys once: by nothing where the window already ends above them", () => {
    const w = world();
    w.raise(336);
    w.resize(390, 844);
    expect(under(w.root), "the window still runs under the keys").toBe("336px");
    w.resize(390, 508);
    expect(under(w.root), "the window ends where the keys begin").toBe("0px");
    w.raise(0);
    w.resize(390, 844);
    expect(under(w.root), "the keys are gone").toBe("");
    w.stop();
  });

  it("lifts a sheet to the keys and no further where a larger text size enlarges the page", () => {
    const w = world((root) => root.style.setProperty("--ui-zoom", "1.25"));
    w.resize(390, 844, 544);
    expect([under(w.root), cover(w.root)], "300 of the window, 240 of the enlarged page").toEqual([
      "240px",
      "240px",
    ]);
    w.resize(390, 844);
    expect(under(w.root)).toBe("");
    w.stop();
  });

  it("lifts nothing twice when the phone is turned with the keys up, whichever of the two is told first", () => {
    for (const steps of [
      [[844, 181, 209]],
      [
        [844, 390, 336],
        [844, 181, 209],
      ],
      [
        [844, 181, 336],
        [844, 181, 209],
      ],
    ]) {
      const w = world();
      w.raise(336);
      w.resize(390, 508);
      expect(under(w.root)).toBe("0px");
      for (const [width, height, keys] of steps) {
        w.raise(keys!);
        w.resize(width!, height!);
      }
      expect(under(w.root), "turned").toBe("0px");
      expect(cover(w.root), "turned").toBe("0px");
      /* Back again the window comes first, with the height the keys had before. */
      w.resize(390, 508);
      w.raise(336);
      w.resize(390, 508);
      expect(under(w.root), "and turned back").toBe("0px");
      w.stop();
    }
  });

  it("lifts nothing twice where the keys' new height is told before the phone has turned", () => {
    const w = world();
    w.resize(844, 390);
    w.raise(209);
    w.resize(844, 181);
    expect(under(w.root)).toBe("0px");
    w.raise(336);
    w.resize(844, 181);
    w.resize(390, 508);
    expect(under(w.root)).toBe("0px");
    w.stop();
  });

  it("lifts by the whole keys after a turn where the window runs on under them", () => {
    const w = world();
    w.raise(336);
    w.resize(390, 844);
    w.raise(209);
    w.resize(844, 390);
    expect(under(w.root)).toBe("209px");
    w.stop();
  });

  it.each([1.2, 1.5, 2])("lifts nothing twice where the page is drawn %f times as large", (zoom) => {
    const w = world();
    const page = (points: number) => Math.round(points / zoom);
    w.resize(page(390), page(844));
    /* The phone tells the height in the page's pixels, unrounded. */
    w.raise(335 / zoom);
    w.resize(page(390), page(844 - 335));
    expect(under(w.root)).toBe("0px");
    expect(cover(w.root)).toBe("0px");
    w.stop();
  });

  it("lifts by what is still covered where a browser pans the page under the keys", () => {
    const w = world();
    w.resize(390, 844, 508);
    expect(under(w.root)).toBe("336px");
    w.resize(390, 844, 508, 150);
    expect(under(w.root)).toBe("186px");
    w.resize(390, 844, 508, 250);
    expect(under(w.root)).toBe("86px");
    w.resize(390, 844, 508, 336);
    expect(under(w.root)).toBe("0px");
    w.resize(390, 844);
    expect(under(w.root), "the keys are gone").toBe("");
    w.stop();
  });

  it("writes nothing on the root while nothing changed", async () => {
    const w = world();
    w.raise(336);
    w.resize(390, 508);
    let written = 0;
    const watch = new MutationObserver((records) => void (written += records.length));
    watch.observe(w.root, { attributes: true });
    w.resize(390, 508);
    w.resize(390, 508);
    await Promise.resolve();
    expect(written).toBe(0);
    watch.disconnect();
    w.stop();
  });

  it("brings a field back that was tapped as the keys came, and leaves the page alone once it is left", () => {
    const w = world();
    w.raise(336);
    w.resize(390, 508);
    expect(w.shown()).toBe(1);
    w.next();
    expect(w.shown(), "once more when the page is drawn again").toBe(2);
    w.raise(376);
    w.resize(390, 468);
    expect(w.shown()).toBe(3);
    w.stop();
    w.next();
    expect(w.shown()).toBe(3);
  });

  it("does not take back what the person scrolled in the frame between", () => {
    const w = world();
    w.raise(336);
    w.resize(390, 508);
    expect(w.shown()).toBe(1);
    w.scroll(60);
    w.next();
    expect(w.shown()).toBe(1);
    w.stop();
  });

  it("keeps what it said while the page is pinched with the keys up, and until they go", () => {
    const w = world((root) => root.style.setProperty("--kb", "12px"));
    w.raise(336);
    w.resize(390, 844);
    w.pinch(1.2);
    expect(under(w.root)).toBe("336px");
    w.raise(0);
    w.pinch(1.2);
    expect(under(w.root)).toBe("12px");
    w.raise(336);
    w.pinch(1.2);
    expect(under(w.root), "and where they come over a pinched page").toBe("336px");
    w.stop();
  });

  it("lifts by what is still covered at every step of the window's way, and leaves what stood at the end", () => {
    const w = world((root) => root.style.setProperty("--kb", "12px"));
    w.raise(344);
    for (const [height, left] of [
      [844, 344],
      [644, 144],
      [560, 60],
      [500, 0],
    ]) {
      w.resize(390, height!);
      expect(under(w.root), `a window of ${height}`).toBe(`${left}px`);
      expect(cover(w.root)).toBe(`${left}px`);
    }
    w.raise(0);
    w.resize(390, 844);
    expect(under(w.root)).toBe("12px");
    w.stop();
    expect(under(w.root)).toBe("12px");
  });
});

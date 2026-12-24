/** @vitest-environment jsdom */
import { useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { followRows, useListWindow } from "../src/lists/list-window.js";

afterEach(cleanup);

describe("a History window over a million messages", () => {
  it("jumps from the second section's spacer in a shared scroller", () => {
    const el = document.createElement("div");
    const section = document.createElement("section");
    const first = document.createElement("div");
    first.dataset.windowTop = "";
    const second = first.cloneNode() as HTMLElement;
    section.append(second);
    el.append(first, section);
    el.getBoundingClientRect = () => new DOMRect(0, 0, 400, 600);
    first.getBoundingClientRect = () => new DOMRect(0, -el.scrollTop, 400, 0);
    second.getBoundingClientRect = () => new DOMRect(0, 700 - el.scrollTop, 400, 0);
    const { result } = renderHook(() =>
      useListWindow({
        scrollerRef: { current: el },
        sectionRef: { current: section },
        count: 1_000_000,
        maxScrollHeight: 8_000_000,
      }),
    );
    act(() => result.current.scrollTo(500_000));
    expect(el.scrollTop).toBe(result.current.offsetOf(500_000));
  });

  it("keeps the scrollbar representable and opens the last row from its end", async () => {
    const el = document.createElement("div");
    const count = 1_000_000;
    const maxScrollHeight = 8_000_000;
    const viewport = 820;
    Object.defineProperty(el, "clientHeight", { value: viewport });
    const options = { scrollerRef: { current: el }, count, maxScrollHeight };
    const { result } = renderHook(() => useListWindow(options));
    expect(result.current.offsetOf(count)).toBeLessThanOrEqual(maxScrollHeight);
    Object.defineProperty(el, "scrollHeight", { get: () => result.current.offsetOf(count) });

    await act(async () => {
      el.scrollTop = el.scrollHeight - viewport;
      el.dispatchEvent(new Event("scroll"));
      await new Promise((resolve) => requestAnimationFrame(resolve));
    });
    expect(result.current.end).toBe(count);
    expect(result.current.end - result.current.start).toBeLessThanOrEqual(60);
    expect(result.current.offsetOf(count)).toBeLessThanOrEqual(maxScrollHeight);
  });
});

describe("the row being read, when letters come and go", () => {
  const rows = (...ids: string[]) =>
    ids.map((id, index) => ({ ids: [id], index, top: 40 + index * 88, height: 88 }));
  const before = rows("a", "b", "c", "d", "e", "f");
  /** The top edge a little into "c". */
  const reading = 40 + 2 * 88 + 10;

  it("follows it when a letter arrives above, and shows the arrival to a reader at the top", () => {
    expect(followRows(before, rows("new", "a", "b", "c", "d", "e", "f"), reading)).toBe(88);
    expect(followRows(before, rows("new", "a", "b", "c", "d", "e", "f"), 0)).toBe(0);
  });

  it("does not run after a row that moved to the top, and lets the others rise when one is put away", () => {
    expect(followRows(before, rows("c", "a", "b", "d", "e", "f"), reading)).toBe(0);
    expect(followRows(before, rows("a", "b", "d", "e", "f"), reading)).toBe(0);
  });

  it("says where it stands when more arrived than is drawn, and lets a talk move to the top alone", () => {
    const many = Array.from({ length: 40 }, (_, k) => `new${k}`);
    const all = [...many, "a", "b", "c", "d", "e", "f"];
    expect(followRows(before, rows(...many.slice(0, 20)), reading, (id) => all.indexOf(id))).toEqual({
      seek: 42,
    });
    const drawnBelow = rows("a", "b", "d", "e", "f").map((row) => ({
      ...row,
      index: row.index + 1,
      top: row.top + 88,
    }));
    const talk = ["c", "a", "b", "d", "e", "f"];
    expect(followRows(before, drawnBelow, reading, (id) => talk.indexOf(id))).toBe(0);
  });

  it("does not read the whole list again for every letter when one arrives", () => {
    /* 350 letters arrived above a reader near row 4,500, and the slice drawn is another one: the
       letters being read stand further down the list than they were drawn. Asking the list for a
       letter's place again for every row — and again for the same letters — is what made one
       arrival read the list 218,610 comparisons. Each answer is remembered within the pass, and
       the looking stops as soon as half of the rows are found: the 15 rows under the edge are
       enough to tell, so the list is read 15 times, once per letter, no more. */
    const list = [
      ...Array.from({ length: 350 }, (_, k) => `new${k}`),
      ...Array.from({ length: 4_650 }, (_, k) => `m${k}`),
    ];
    const drawn = Array.from({ length: 30 }, (_, k) => ({
      ids: [`m${4_490 + k}`],
      index: 4_490 + k,
      top: 40 + k * 88,
      height: 88,
    }));
    const now = Array.from({ length: 30 }, (_, k) => ({
      ids: [`late${k}`],
      index: 4_840 + k,
      top: 40 + (4_840 + k) * 88,
      height: 88,
    }));
    const edge = 40 + 15 * 88 + 10;
    let walks = 0;
    let comparisons = 0;
    const slotOf = (id: string): number => {
      walks += 1;
      for (let k = 0; k < list.length; k += 1) {
        comparisons += 1;
        if (list[k] === id) return k;
      }
      return -1;
    };
    expect(followRows(drawn, now, edge, slotOf)).toEqual({ seek: 4_855 });
    expect(walks, "the list was read once per letter under the edge").toBe(15);
    expect(comparisons, "the same letters were walked again").toBe(72_945);
  });
});

describe("a filter that makes the list another list", () => {
  const ROW = 80;
  const VIEW = 800;
  const all = Array.from({ length: 5_000 }, (_, k) => `m${k}`);
  /** The list as it stands: the letters the filter leaves, and which list they are. */
  let letters: readonly string[] = all;
  let listKey = "whole";

  const saved: [object, string, PropertyDescriptor | undefined][] = [];
  const stub = (target: object, key: string, desc: PropertyDescriptor): void => {
    saved.push([target, key, Object.getOwnPropertyDescriptor(target, key)]);
    Object.defineProperty(target, key, { configurable: true, ...desc });
  };
  const heightOf = (el: Element): number => {
    if (!(el instanceof HTMLElement)) return 0;
    if (el.dataset.row !== undefined) return ROW;
    return el.style.height ? parseFloat(el.style.height) : 0;
  };

  function FilteredPane() {
    const scrollerRef = useRef<HTMLDivElement>(null);
    const win = useListWindow({
      scrollerRef,
      count: letters.length,
      slotOf: (id) => letters.indexOf(id),
      listKey,
    });
    return (
      <div ref={scrollerRef} className="scroller">
        <div aria-hidden style={{ height: win.padTop }} />
        {letters.slice(win.start, win.end).map((id, k) => (
          <div key={id} data-index={win.start + k} data-id={id} data-row />
        ))}
        <div aria-hidden style={{ height: win.padBottom }} />
      </div>
    );
  }

  let root: Root | null = null;
  let host: HTMLElement | null = null;

  beforeEach(() => {
    letters = all;
    listKey = "whole";
    const scrollTop = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop")!;
    stub(HTMLElement.prototype, "offsetHeight", {
      get(this: HTMLElement) {
        return heightOf(this);
      },
    });
    stub(Element.prototype, "clientHeight", {
      get(this: Element) {
        return this.classList.contains("scroller") ? VIEW : 0;
      },
    });
    stub(Element.prototype, "scrollTop", {
      get(this: Element) {
        return scrollTop.get!.call(this) as number;
      },
      set(this: Element, v: number) {
        const max = this.classList.contains("scroller")
          ? Math.max(0, [...this.children].reduce((n, c) => n + heightOf(c), 0) - VIEW)
          : Number.POSITIVE_INFINITY;
        scrollTop.set!.call(this, Math.max(0, Math.min(max, v)));
      },
    });
  });

  afterEach(async () => {
    if (root !== null) await act(() => root.unmount());
    root = null;
    host?.remove();
    host = null;
    document.body.innerHTML = "";
    for (const [target, key, desc] of saved.splice(0).reverse()) {
      if (desc) Object.defineProperty(target, key, desc);
      else delete (target as Record<string, unknown>)[key];
    }
  });

  it("holds nothing when the filter makes the list another list", async () => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(() => root.render(<FilteredPane />));
    const scroller = host.querySelector<HTMLElement>(".scroller")!;
    await act(async () => {
      scroller.scrollTop = 16_013;
      scroller.dispatchEvent(new Event("scroll"));
      await new Promise((resolve) => requestAnimationFrame(resolve));
    });
    expect(scroller.scrollTop).toBe(16_013);
    letters = all.slice(100);
    listKey = "kept";
    await act(() => root.render(<FilteredPane />));
    await act(async () => {
      for (let frame = 0; frame < 3; frame += 1) await new Promise(requestAnimationFrame);
    });
    /* The filter takes the first 100 of 5,000 rows away: letter 201, which stood at 16,013, now
       stands at 8,013 — the list chased it there and kept it in place. A filter makes the list
       another list: nothing of the last one is held, and the scroller stays where the reader left
       it instead of dragging the letter being read into the filtered rows. */
    expect(scroller.scrollTop, "the filter dragged the letter being read into the filtered list").toBe(
      16_013,
    );
  });
});

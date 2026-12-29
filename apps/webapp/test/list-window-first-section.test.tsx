/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import * as React from "react";
import { useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  ESTIMATED_ROW_PX,
  FALLBACK_VIEWPORT_PX,
  useListWindow,
  WINDOW_TOP,
  type ListWindow,
} from "@ohmail/app-logic/lists/list-window";

/**
 * THE FIRST SLICE OF A SECTION LIST. Before any layout pass has said whether the items carry
 * `data-index`, a section's floor is the fallback first slice — the same span the window draws
 * once the viewport arrives — so the first render does not draw rows it drops again at once.
 * The list below mirrors what `WindowRows` renders: one scroller, one section, a top spacer.
 */

const act = (React as unknown as { act: (cb: () => Promise<void> | void) => Promise<void> }).act;
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** The fallback first slice at defaults: the fallback viewport's span plus the overscan below. */
const FIRST_SLICE = Math.floor(FALLBACK_VIEWPORT_PX / ESTIMATED_ROW_PX) + 1 + 8;

interface SectionListProps {
  count: number;
  stamp: boolean;
  section?: boolean;
  cursor?: { id: string; index: number };
  onRender?: (win: ListWindow) => void;
}

function SectionList({ count, stamp, section = true, cursor, onRender }: SectionListProps) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const sectionRef = useRef<HTMLDivElement>(null);
  const win = useListWindow({
    scrollerRef,
    sectionRef: section ? sectionRef : undefined,
    count,
    cursor,
  });
  const rows = [];
  for (let k = 0; k < win.end - win.start; k += 1) {
    rows.push(
      <div
        key={win.start + k}
        className="row"
        data-id={`r${win.start + k}`}
        {...(stamp ? { "data-index": win.start + k } : {})}
      />,
    );
  }
  onRender?.(win);
  return (
    <div ref={scrollerRef} className="scroller">
      <div aria-hidden {...{ [WINDOW_TOP]: "" }} style={{ height: win.padTop }} />
      <div ref={sectionRef} className="section">
        {rows}
      </div>
      {win.padBottom > 0 ? (
        <div aria-hidden className="pad-bottom" style={{ height: win.padBottom }} />
      ) : null}
    </div>
  );
}

let roots: Root[] = [];
afterEach(async () => {
  for (const r of roots) await act(() => r.unmount());
  roots = [];
  document.body.innerHTML = "";
});

async function mount(
  props: SectionListProps,
): Promise<{ host: HTMLElement; root: Root; seen: ListWindow[] }> {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push(root);
  const seen: ListWindow[] = [];
  await act(() =>
    root.render(<SectionList {...props} onRender={(win) => { seen.push(win); }} />),
  );
  return { host, root, seen };
}

describe("a section list opens without drawing offscreen senders", () => {
  it("draws the fallback first slice first, then follows a cursor to the last row", async () => {
    const { host, root, seen } = await mount({ count: 47, stamp: true });
    const first = seen[0]!;
    expect(
      first.end - first.start,
      "the first render draws the fallback slice, not the whole list",
    ).toBe(FIRST_SLICE);
    expect(first.start, "the slice starts at zero").toBe(0);
    expect(first.padBottom, "the rest of the list keeps its room").toBeGreaterThan(0);
    expect(first.offsetOf(47), "the sums still price the whole list").toBe(47 * ESTIMATED_ROW_PX);

    const scroller = host.querySelector<HTMLElement>(".scroller")!;
    const height = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
      configurable: true,
      get(this: HTMLElement) {
        return this.classList.contains("row") ? 40 : 0;
      },
    });
    Object.defineProperty(scroller, "clientHeight", { value: ESTIMATED_ROW_PX * 8 });
    try {
      await act(async () => {
        window.dispatchEvent(new Event("resize"));
      });
      await act(() =>
        root.render(
          <SectionList count={47} stamp cursor={{ id: "r46", index: 46 }} />,
        ),
      );
      expect(
        host.querySelector('[data-id="r46"]'),
        "the cursor's row is drawn at the end of the list",
      ).not.toBeNull();
    } finally {
      if (height) Object.defineProperty(HTMLElement.prototype, "offsetHeight", height);
    }
  });

  it("leaves the whole-list renders alone: a plain list, an unstamped section, a short section", async () => {
    const plain = await mount({ count: 47, stamp: true, section: false });
    expect(
      plain.seen[0]!.end - plain.seen[0]!.start,
      "without a section, the first render still draws the whole list",
    ).toBe(47);

    const unstamped = await mount({ count: 47, stamp: false });
    expect(
      unstamped.host.querySelectorAll(".row").length,
      "a section that stamps nothing renders whole after stamp detection",
    ).toBe(47);

    const short = await mount({ count: 10, stamp: true });
    expect(
      short.seen[0]!.end - short.seen[0]!.start,
      "a short section stays whole",
    ).toBe(10);
  });
});
/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { SearchView } from "../../src/calsearch/index.js";
import { actLog, rangeInput, Words, type ActLog } from "../support/range-world.js";

afterEach(cleanup);

/** The route's words, as the frame would hold them. */
function Held({ log, first }: { log: ActLog; first: string }) {
  const [q, setQ] = useState(first);
  return (
    <Words>
      <SearchView input={rangeInput()} acts={log.acts} query={q} onQuery={setQ} held={null} />
    </Words>
  );
}

/** jsdom lays nothing out: every box is stamped by hand. */
function box(el: Element, top: number, bottom: number): void {
  el.getBoundingClientRect = () => new DOMRect(0, top, 320, bottom - top);
}

/** The results list as a 100 px-high scroller standing at the top of the page. */
function searchList(container: HTMLElement): HTMLElement {
  const list = container.querySelector<HTMLElement>("[data-scroll=calsearch]")!;
  Object.defineProperty(list, "clientHeight", { configurable: true, get: () => 100 });
  box(list, 0, 100);
  return list;
}

describe("Search: the row the keys stand on stays in view", () => {
  it("ArrowDown scrolls the new row into the list, keeps the field focused, and Enter opens it", () => {
    const log = actLog();
    const { container } = render(<Held log={log} first="tech" />);
    const field = screen.getByRole("searchbox", { name: "Search" }) as HTMLInputElement;
    field.focus();
    const list = searchList(container);
    const rows = [...list.querySelectorAll<HTMLElement>(".oh-erow")];
    expect(rows).toHaveLength(2);
    box(rows[1]!, 110, 150);
    fireEvent.keyDown(field, { key: "ArrowDown" });
    expect(list.scrollTop).toBe(50);
    expect(document.activeElement).toBe(field);
    fireEvent.keyDown(field, { key: "Enter" });
    expect(log.said).toEqual(["reveal old"]);
  });

  it("ArrowUp back over the top row returns the list to the top, and Enter opens it", () => {
    const log = actLog();
    const { container } = render(<Held log={log} first="tech" />);
    const field = screen.getByRole("searchbox", { name: "Search" }) as HTMLInputElement;
    field.focus();
    const list = searchList(container);
    const rows = [...list.querySelectorAll<HTMLElement>(".oh-erow")];
    box(rows[0]!, -50, -10);
    box(rows[1]!, 110, 150);
    fireEvent.keyDown(field, { key: "ArrowDown" });
    expect(list.scrollTop).toBe(50);
    fireEvent.keyDown(field, { key: "ArrowUp" });
    expect(list.scrollTop).toBe(0);
    fireEvent.keyDown(field, { key: "Enter" });
    expect(log.said).toEqual(["reveal tech"]);
  });
});

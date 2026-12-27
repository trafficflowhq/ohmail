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

describe("Search: the field keeps its selection keys", () => {
  it("Shift+ArrowDown is the selection's, not the cursor's, and a plain Enter still opens the first hit", () => {
    const log = actLog();
    render(<Held log={log} first="tech" />);
    const field = screen.getByRole("searchbox", { name: "Search" }) as HTMLInputElement;
    field.focus();
    expect(fireEvent.keyDown(field, { key: "ArrowDown", shiftKey: true })).toBe(true);
    fireEvent.keyDown(field, { key: "Enter" });
    expect(log.said).toEqual(["reveal tech"]);
  });

  it("plain arrows stay the field's own; a mod chord is left alone and logs nothing", () => {
    const log = actLog();
    render(<Held log={log} first="tech" />);
    const field = screen.getByRole("searchbox", { name: "Search" }) as HTMLInputElement;
    field.focus();
    expect(fireEvent.keyDown(field, { key: "ArrowDown" })).toBe(false);
    expect(fireEvent.keyDown(field, { key: "ArrowUp", metaKey: true })).toBe(true);
    expect(fireEvent.keyDown(field, { key: "Enter", ctrlKey: true })).toBe(true);
    fireEvent.keyDown(field, { key: "Enter" });
    expect(log.said).toEqual(["reveal old"]);
  });
});

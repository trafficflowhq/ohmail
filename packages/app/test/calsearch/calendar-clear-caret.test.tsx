/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { SearchView } from "../../src/calsearch/index.js";
import { actLog, rangeInput, Words, type ActLog } from "../support/range-world.js";

afterEach(cleanup);

/** The route's words, as the frame would hold them. */
function Held({ log, first }: { log: ActLog; first?: string }) {
  const [q, setQ] = useState(first);
  return (
    <Words lang="en">
      <SearchView input={rangeInput()} acts={log.acts} query={q} onQuery={setQ} held={null} />
    </Words>
  );
}

describe("clearing the search by keyboard", () => {
  it("keyboard activation of Clear puts the caret back in the field", () => {
    const log = actLog();
    render(<Held log={log} first="tech check" />);
    const clear = screen.getByRole("button", { name: "Clear" });
    clear.focus();
    fireEvent.click(clear, { detail: 0 });
    const field = screen.getByRole("searchbox", { name: "Search" });
    expect(field.value).toBe("");
    expect(document.activeElement).toBe(field);
    expect(screen.queryByRole("button", { name: "Clear" })).toBeNull();
  });

  it("a pointer press on Clear empties the query and keeps the focus policy", () => {
    const log = actLog();
    render(<Held log={log} first="tech check" />);
    const field = screen.getByRole("searchbox", { name: "Search" });
    field.focus();
    fireEvent.change(field, { target: { value: "tech check" } });
    expect(field.value).toBe("tech check");
    const clear = screen.getByRole("button", { name: "Clear" });
    clear.focus();
    fireEvent.click(clear, { detail: 1 });
    expect(field.value).toBe("");
    expect(document.activeElement).not.toBe(field);
  });
});

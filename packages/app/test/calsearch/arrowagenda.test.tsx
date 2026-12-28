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

const status = () => document.querySelector('[role="status"]') as HTMLElement | null;

describe("Search: the arrows say what they land on", () => {
  it("each arrow names the row it lands on, and the field keeps focus", () => {
    const log = actLog();
    render(<Held log={log} first="tech" />);
    const field = screen.getByRole("searchbox", { name: "Search" }) as HTMLInputElement;
    field.focus();
    expect(status()!.textContent).toBe("");
    fireEvent.keyDown(field, { key: "ArrowDown" });
    const said = status()!.textContent;
    expect(said).toContain("2 Oct");
    expect(said).toContain("10:00");
    expect(said).toContain("Tech check");
    expect(said).not.toContain("main hall");
    expect(document.activeElement).toBe(field);
    fireEvent.keyDown(field, { key: "ArrowUp" });
    expect(status()!.textContent).toContain("20 Nov");
    expect(status()!.textContent).toContain("main hall");
  });

  it("clearing the field empties what it says, the count keeps describing the field, and a date announces alone", () => {
    const log = actLog();
    render(<Held log={log} first="tech" />);
    const field = screen.getByRole("searchbox", { name: "Search" }) as HTMLInputElement;
    const described = field.getAttribute("aria-describedby");
    expect(described).toBeTruthy();
    expect(document.getElementById(described!)?.textContent).toContain("2 events");
    field.focus();
    fireEvent.keyDown(field, { key: "ArrowDown" });
    expect(field.getAttribute("aria-describedby")).toBe(described);
    expect(document.getElementById(described!)?.textContent).toContain("2 events");
    fireEvent.change(field, { target: { value: "" } });
    expect(status()!.textContent).toBe("");
    cleanup();
    render(<Held log={actLog()} first="20 nov" />);
    const dayField = screen.getByRole("searchbox", { name: "Search" }) as HTMLInputElement;
    dayField.focus();
    fireEvent.keyDown(dayField, { key: "ArrowDown" });
    fireEvent.keyDown(dayField, { key: "ArrowUp" });
    expect(status()!.textContent).toContain("20 Nov");
    expect(status()!.textContent).not.toContain("Tech check");
  });
});

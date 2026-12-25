/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { SearchView } from "../../src/calsearch/index.js";
import { actLog, rangeInput, Words, type ActLog } from "../support/range-world.js";

afterEach(cleanup);

/** The route's words, as the frame would hold them. */
function Held({
  log,
  first = "",
  lang = "en" as "en" | "de",
  input = rangeInput(),
}: {
  log: ActLog;
  first?: string;
  lang?: "en" | "de";
  input?: ReturnType<typeof rangeInput>;
}) {
  const [q, setQ] = useState(first);
  return (
    <Words lang={lang}>
      <SearchView
        input={input}
        acts={log.acts}
        query={q}
        onQuery={setQ}
        held={{ from: "2026-05-10", to: "2027-05-09" }}
      />
    </Words>
  );
}

/** What a screen reader says of an element after its name: the notes it is described by. */
const saidOf = (el: Element) =>
  (el.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .map((id) => document.getElementById(id)?.textContent ?? "")
    .join(" ");

describe("the keyboard reader of a corrected search", () => {
  it("hears the correction and the count of what the field was read as", () => {
    render(<Held log={actLog()} first="tehc check" />);
    const field = screen.getByRole("searchbox", { name: "Search" });
    expect(saidOf(field)).toBe("Read as tech check 2 events");
    expect(screen.getByText("tech check")).toBeTruthy();
    expect(screen.getByText("2 events")).toBeTruthy();
  });
  it("once the word is right only the count is said, and clearing leaves no description", () => {
    render(<Held log={actLog()} first="tehc check" />);
    const field = screen.getByRole("searchbox", { name: "Search" });
    field.focus();
    fireEvent.change(field, { target: { value: "tech check" } });
    expect(saidOf(field)).toBe("2 events");
    expect(document.activeElement).toBe(field);
    fireEvent.change(field, { target: { value: "" } });
    expect(field.getAttribute("aria-describedby")).toBeNull();
    expect(document.body.textContent).not.toContain("Read as");
  });
});

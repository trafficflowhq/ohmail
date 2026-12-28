/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { SearchView } from "../../src/calsearch/index.js";
import { actLog, at, ev, rangeInput, Words } from "../support/range-world.js";

afterEach(cleanup);

const status = () => document.querySelector('[role="status"]') as HTMLElement | null;

/** Two events on the same afternoon with the same title, so the words alone cannot tell them apart. */
function pair() {
  return [
    ev("first one", "Tech check", at(2026, 11, 20, 16), at(2026, 11, 20, 17)),
    ev("second one", "Tech check", at(2026, 11, 20, 16), at(2026, 11, 20, 17)),
  ];
}

function shown(query: string) {
  render(
    <Words>
      <SearchView
        input={rangeInput({ events: pair() })}
        acts={actLog().acts}
        query={query}
        onQuery={() => undefined}
        held={null}
      />
    </Words>,
  );
  const field = screen.getByRole("searchbox", { name: "Search" }) as HTMLInputElement;
  field.focus();
  return field;
}

describe("Search: two identical events, each step says where it stands", () => {
  it("each arrow names which of the two it lands on", () => {
    const field = shown("tech");
    fireEvent.keyDown(field, { key: "ArrowDown" });
    const first = status()!.textContent;
    expect(first).toContain("20 Nov");
    expect(first).toContain("16:00");
    expect(first).toContain("Tech check");
    expect(first.endsWith("(2/2)")).toBe(true);
    fireEvent.keyDown(field, { key: "ArrowUp" });
    const second = status()!.textContent;
    expect(second).toContain("20 Nov");
    expect(second).toContain("16:00");
    expect(second).toContain("Tech check");
    expect(second.endsWith("(1/2)")).toBe(true);
  });

  it("the first event takes a fraction, the date row stays alone", () => {
    const field = shown("20 nov");
    fireEvent.keyDown(field, { key: "ArrowDown" });
    expect(status()!.textContent.endsWith("(1/2)")).toBe(true);
    fireEvent.keyDown(field, { key: "ArrowUp" });
    const said = status()!.textContent;
    expect(said).toContain("Fri 20 Nov");
    expect(said).not.toContain("Tech check");
    expect(said).not.toContain("(");
  });
});

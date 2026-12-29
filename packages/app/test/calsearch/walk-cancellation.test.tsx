/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { SearchView } from "../../src/calsearch/index.js";
import { actLog, at, ev, rangeInput, Words } from "../support/range-world.js";

afterEach(cleanup);

const status = () => document.querySelector('[role="status"]') as HTMLElement | null;

const early = () => ev("early one", "Workshop", at(2026, 11, 20, 14), at(2026, 11, 20, 15));
const late = (more: Partial<ReturnType<typeof ev>> = {}) =>
  ev("late one", "Workshop", at(2026, 11, 20, 16), at(2026, 11, 20, 17), {
    state: "off",
    ...more,
  });

function shown(events: ReturnType<typeof ev>[]) {
  render(
    <Words lang="en">
      <SearchView
        input={rangeInput({ events })}
        acts={actLog().acts}
        query="Workshop"
        onQuery={() => undefined}
        held={null}
      />
    </Words>,
  );
  const field = screen.getByRole("searchbox", { name: "Search" }) as HTMLInputElement;
  field.focus();
  return field;
}

describe("Search: walking to a cancelled hit hears the cancellation", () => {
  it("the live words say cancelled for a struck hit, with the fraction still last", () => {
    const field = shown([early(), late()]);
    fireEvent.keyDown(field, { key: "ArrowDown" });
    expect(status()!.textContent).toBe("Fri 20 Nov 16:00 Workshop cancelled (2/2)");
  });

  it("a letter that mentions cancellation adds no second warning", () => {
    const field = shown([
      early(),
      late({
        waits: true,
        second: "Cancelled by the organizer",
        letter: { id: "note", cancelled: true, text: "Cancelled by the organizer" },
      }),
    ]);
    fireEvent.keyDown(field, { key: "ArrowDown" });
    const said = status()!.textContent;
    expect(said).toBe("Fri 20 Nov 16:00 Workshop cancelled (2/2)");
    expect(said.match(/cancel/gi)).toHaveLength(1);
  });

  it("walking back up to the plain event drops the word and keeps the field", () => {
    const field = shown([early(), late()]);
    fireEvent.keyDown(field, { key: "ArrowDown" });
    fireEvent.keyDown(field, { key: "ArrowUp" });
    expect(status()!.textContent).toBe("Fri 20 Nov 14:00 Workshop (1/2)");
    expect(document.activeElement).toBe(field);
  });
});

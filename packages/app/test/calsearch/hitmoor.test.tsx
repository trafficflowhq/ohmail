/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import type { ViewEvent } from "@ohmail/app-logic/calendar";
import { SearchView } from "../../src/calsearch/index.js";
import { at, ev, actLog, rangeInput, Words, type ActLog } from "../support/range-world.js";

afterEach(cleanup);

/** The route's words, as the frame would hold them. */
function Held({ log, events }: { log: ActLog; events: readonly ViewEvent[] }) {
  const [q, setQ] = useState("tech");
  return (
    <Words>
      <SearchView input={rangeInput({ events })} acts={log.acts} query={q} onQuery={setQ} held={null} />
    </Words>
  );
}

const tech = ev("tech", "Tech check", at(2026, 11, 20, 16), at(2026, 11, 20, 17));
const old = ev("old", "Tech check", at(2026, 10, 2, 10), at(2026, 10, 2, 11));
const added = ev("new", "Tech check", at(2026, 10, 1, 10), at(2026, 10, 1, 11));

describe("Search: the cursor stays on the surviving result", () => {
  it("a shrinking list leaves Enter on what survived, and a later arrow steps to the new one", () => {
    const log = actLog();
    const view = render(<Held log={log} events={[tech, old]} />);
    const field = screen.getByRole("searchbox", { name: "Search" }) as HTMLInputElement;
    field.focus();
    fireEvent.keyDown(field, { key: "ArrowDown" });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(log.said).toEqual(["reveal old"]);

    view.rerender(<Held log={log} events={[tech]} />);
    fireEvent.keyDown(field, { key: "Enter" });
    expect(log.said).toEqual(["reveal old", "reveal tech"]);

    view.rerender(<Held log={log} events={[tech, added]} />);
    fireEvent.keyDown(field, { key: "Enter" });
    expect(log.said).toEqual(["reveal old", "reveal tech", "reveal tech"]);

    fireEvent.keyDown(field, { key: "ArrowDown" });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(log.said).toEqual(["reveal old", "reveal tech", "reveal tech", "reveal new"]);
  });
});

/** @vitest-environment jsdom */
/** The two items in the More menu say what opens behind them. */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EditorActionBar } from "../../src/calendar/EditorActionBar.js";
import type { EventDraft } from "../../src/calendar/event-draft.js";
import { Words } from "../support/range-world.js";

afterEach(cleanup);

function bar(): { duplicate: ReturnType<typeof vi.fn>; change: ReturnType<typeof vi.fn> } {
  const duplicate = vi.fn();
  const change = vi.fn();
  render(
    <Words>
      <EditorActionBar
        items={[]}
        duplicate={duplicate}
        blocked={false}
        timeZone="UTC"
        draft={{ busy: true, private: false } as EventDraft}
        change={change}
      />
    </Words>,
  );
  return { duplicate, change };
}

function openMore(): void {
  fireEvent.click(screen.getByRole("button", { name: "More" }));
}

describe("the More menu announces what each item opens", () => {
  it("Time zone says dialog, Show as says menu, Private says nothing", () => {
    bar();
    openMore();
    const zone = screen.getByRole("menuitem", { name: "Time zone" });
    expect(zone.getAttribute("aria-haspopup")).toBe("dialog");
    const showAs = screen.getByRole("menuitem", { name: "Show as" });
    expect(showAs.getAttribute("aria-haspopup")).toBe("menu");
    const priv = screen.getByRole("menuitemradio", { name: "Private" });
    expect(priv.hasAttribute("aria-haspopup")).toBe(false);
  });

  it("Show as opens its menu of its own without changing anything", () => {
    const { duplicate, change } = bar();
    openMore();
    fireEvent.click(screen.getByRole("menuitem", { name: "Show as" }));
    expect(screen.getByRole("menu", { name: "Show as" })).toBeTruthy();
    expect(duplicate).not.toHaveBeenCalled();
    expect(change).not.toHaveBeenCalled();
  });
});

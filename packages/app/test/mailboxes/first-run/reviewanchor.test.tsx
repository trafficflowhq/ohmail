/** @vitest-environment jsdom */
import type { ComponentProps } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SeedReview } from "../../../src/mailboxes/first-run/SeedReview.js";

/**
 * The confirm keeps the keys while it works: busy takes the place of `disabled` on the ink button, so the person who
 * pressed it stays on it, the button says it is busy and takes no second press, and a refused attempt gives it back
 * as an ordinary enabled press.
 */
type Props = ComponentProps<typeof SeedReview>;

/* A ticked address the filter ("zzz") hides, so the count is one and the list is empty. */
const HIDDEN = "the-held-one@kept.example";

function fixture(at: "confirming" | "ready", checked: ReadonlySet<string>, confirm: () => void): Props {
  const view = {
    say: (key: string) => key,
    offer: {
      owed: true,
      reopened: false,
      fresh: false,
      reopen: vi.fn(),
      later: vi.fn(),
      nothingToDecide: vi.fn(),
      done: vi.fn(),
    },
    review: {
      phase:
        at === "confirming"
          ? { at, review: { candidates: [{}], excluded: [] } }
          : { at, error: null, review: { candidates: [{}], excluded: [] } },
      nothing: false,
      filter: "zzz",
      setFilter: vi.fn(),
      shown: [],
      actionable: [],
      shownChecked: 0,
      bulkOffered: false,
      checked,
      toggle: vi.fn(),
      setShown: vi.fn(),
      confirm,
    },
  };
  return view as unknown as Props;
}

afterEach(cleanup);

describe("the confirm while saving", () => {
  it("stays on the pressed button, says it is busy, takes no second press, and acts again when ready", () => {
    const confirm = vi.fn();
    const checked = new Set([HIDDEN]);
    const { rerender } = render(<SeedReview {...fixture("confirming", checked, confirm)} />);
    const saving = screen.getByRole("button", { name: "seed.confirming" });
    saving.focus();
    expect(document.activeElement).toBe(saving);
    expect((saving as HTMLButtonElement).disabled).toBe(false);
    expect(saving.getAttribute("aria-busy")).toBe("true");
    expect(saving.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(saving);
    expect(confirm).not.toHaveBeenCalled();
    rerender(<SeedReview {...fixture("ready", checked, confirm)} />);
    const ready = screen.getByRole("button", { name: "seed.confirm" });
    expect(document.activeElement).toBe(ready);
    fireEvent.click(ready);
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it("keeps the confirm natively disabled while nothing is ticked", () => {
    const confirm = vi.fn();
    render(<SeedReview {...fixture("ready", new Set(), confirm)} />);
    const button = screen.getByRole("button", { name: "seed.confirm" });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(button);
    expect(confirm).not.toHaveBeenCalled();
  });
});

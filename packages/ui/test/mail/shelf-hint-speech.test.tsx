/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { RailEntry } from "../../src/mail/index.js";

/**
 * A sub entry whose drawn name is its folder name, with the whole name handed as its title: when the spoken label
 * already opens with that name followed by ", " (hint, count), the title repeats what is heard and is not said as a
 * description. A title that says something new is still heard.
 */
afterEach(cleanup);

describe("a folder name heard once", () => {
  it("a sub entry's label that starts with its name does not repeat it as a description", () => {
    render(
      <RailEntry kind="sub" count="3" hint="Work" label="Bills, 3 unread, Work" title="Bills">
        Bills
      </RailEntry>,
    );
    const entry = screen.getByRole("button", { name: "Bills, 3 unread, Work" });
    expect(entry.getAttribute("aria-description")).toBeNull();
    expect(entry.getAttribute("data-tip")).toBe("Bills");
  });

  it("a title that says more than the name is still the description", () => {
    const { rerender: again } = render(
      <RailEntry kind="sub" count="3" hint="Work" label="Bills, 3 unread, Work" title="Bills">
        Bills
      </RailEntry>,
    );
    again(
      <RailEntry kind="sub" count="3" hint="Work" label="Bills, 3 unread, Work" title="Work / Bills">
        Bills
      </RailEntry>,
    );
    const entry = screen.getByRole("button", { name: "Bills, 3 unread, Work" });
    expect(entry.getAttribute("aria-description")).toBe("Work / Bills");
    expect(entry.getAttribute("data-tip")).toBe("Work / Bills");
  });
});

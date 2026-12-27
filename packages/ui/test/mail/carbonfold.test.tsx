/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MessageHead } from "../../src/mail/index.js";

afterEach(() => cleanup());

/** A head with a To of three and a Cc of two, folded to at most max names per field. */
function head(max: number, onToggle: () => void) {
  return (
    <MessageHead
      sender={{ name: "Sender", address: "sender@example.test" }}
      stamp={{ when: "", full: false, title: "Full dates" }}
      to={[
        { word: "to", people: [{ name: "A" }, { name: "B" }, { name: "C" }] },
        { word: "cc", people: [{ name: "Jo" }, { name: "Kim" }] },
      ]}
      details={{
        label: "Details",
        open: false,
        name: "Recipients",
        max,
        lines: [],
        onToggle,
        more: (group) => ({ text: "+1", name: `${group.word} more` }),
      }}
    />
  );
}

describe("a narrowing recipients line keeps the keyboard place in its own field", () => {
  it("moves focus to the more button of the field the focused person stood in", () => {
    const toggle = vi.fn();
    const { rerender } = render(head(2, toggle));
    const kim = screen.getByRole("button", { name: "Kim" });
    kim.focus();
    expect(document.activeElement).toBe(kim);
    rerender(head(1, toggle));
    expect(screen.queryByRole("button", { name: "Kim" })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "cc more" }));
    expect(toggle).not.toHaveBeenCalled();
  });

  it("leaves focus on the same person when the narrower line still shows them", () => {
    const toggle = vi.fn();
    const { rerender } = render(head(2, toggle));
    const jo = screen.getByRole("button", { name: "Jo" });
    jo.focus();
    rerender(head(1, toggle));
    expect(document.activeElement).toBe(jo);
    expect(toggle).not.toHaveBeenCalled();
  });
});

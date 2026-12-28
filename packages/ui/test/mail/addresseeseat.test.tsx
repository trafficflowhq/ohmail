/** @vitest-environment jsdom */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MessageHead } from "../../src/mail/index.js";

afterEach(() => {
  cleanup();
});

function head({
  word = "to",
  label = "Details",
  secondName = "Kim",
  secondTitle = "kim@lichtgrat.example",
  kimPress = vi.fn(),
  joPress = vi.fn(),
}: {
  word?: string;
  label?: string;
  secondName?: string;
  secondTitle?: string;
  kimPress?: (anchor: HTMLElement) => void;
  joPress?: (anchor: HTMLElement) => void;
} = {}) {
  return (
    <MessageHead
      sender={{ name: "Sender", address: "sender@lichtgrat.example" }}
      stamp={{ when: "", full: false, title: "Full dates" }}
      to={[
        {
          word,
          people: [
            { name: "Jo", title: "jo@lichtgrat.example", onPress: joPress },
            { name: secondName, title: secondTitle, onPress: kimPress },
          ],
        },
      ]}
      details={{ label, open: false, max: 2, lines: [] }}
    />
  );
}

describe("a translated field word keeps the keyboard on its recipient", () => {
  it("leaves the focused button standing when only the field word changes", () => {
    const kimPress = vi.fn();
    const joPress = vi.fn();
    const view = render(head({ kimPress, joPress }));
    const kim = screen.getByRole("button", { name: "Kim" });
    kim.focus();
    expect(document.activeElement).toBe(kim);
    view.rerender(head({ word: "an", kimPress, joPress }));
    expect(screen.getByText("an")).toBeTruthy();
    expect(document.activeElement, "focus left the recipient").toBe(kim);
    act(() => {
      (document.activeElement as HTMLElement).click();
    });
    expect(kimPress).toHaveBeenCalledTimes(1);
    expect(joPress).not.toHaveBeenCalled();
  });

  it("keeps focus on a name whose details label changed", () => {
    const view = render(head());
    const kim = screen.getByRole("button", { name: "Kim" });
    kim.focus();
    view.rerender(head({ label: "More about this" }));
    expect(document.activeElement).toBe(kim);
  });

  it("gives a new contact in the same place its own control, and the keyboard stays in the field", () => {
    const view = render(head());
    const kim = screen.getByRole("button", { name: "Kim" });
    kim.focus();
    view.rerender(head({ secondName: "Lou", secondTitle: "lou@lichtgrat.example" }));
    const lou = screen.getByRole("button", { name: "Lou" });
    expect(kim.isConnected, "Kim's control became Lou's").toBe(false);
    // The person in hand went away: the field's last name takes the keys, so they do not fall to the page.
    expect(document.activeElement).toBe(lou);
  });
});

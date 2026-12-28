/** @vitest-environment jsdom */
/**
 * The tray's choices are buttons whose label alone is a place word. A reader that gets no description
 * from `aria-description` must still hear the sentence that says where the sender goes, and one whose
 * description repeats the label gets no description at all: the word said twice is noise.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { rowSwipe, type RowSwipe } from "../../src/mail/Lists/row-swipe.js";

afterEach(cleanup);

type Choices = NonNullable<RowSwipe["tray"]>["choices"];

const openTray = (choices: Choices) => ({
  label: "Choose",
  choices,
  threshold: 76,
  open: true,
  show: vi.fn(),
  close: vi.fn(),
});

const press = () => undefined;

const draw = (choices: Choices) => render(<>{rowSwipe({ pulled: 0, tray: openTray(choices) }).back}</>);

describe("a tray choice says its destination once", () => {
  it("leaves a choice whose description is only its own word without a description", () => {
    draw([
      {
        label: "News",
        icon: "mail",
        suggested: true,
        description: "News",
        press,
      },
    ]);
    const button = screen.getByRole("button", { name: "News" });
    expect(button.hasAttribute("aria-description")).toBe(false);
    expect(button.hasAttribute("aria-describedby")).toBe(false);
    expect(document.querySelectorAll("[hidden]")).toHaveLength(0);
  });

  it("hears where a sender moves, as a description and as hidden words", () => {
    draw([{ label: "Ohbox", icon: "mail", description: "Move sender to Ohbox", press }]);
    const button = screen.getByRole("button", { name: "Ohbox" });
    expect(button.getAttribute("aria-description")).toBe("Move sender to Ohbox");
    const id = button.getAttribute("aria-describedby");
    expect(id).not.toBeNull();
    const words = document.getElementById(id ?? "");
    expect(words?.textContent).toBe("Move sender to Ohbox");
    expect(words?.hasAttribute("hidden")).toBe(true);
  });
});

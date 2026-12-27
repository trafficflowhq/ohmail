/** @vitest-environment jsdom */
/**
 * The keep-time question was said twice: once as the toolbar's name and once as the exposed note before the buttons.
 * Where the note repeats the toolbar label it is hidden from what reads; where it says something else it stays said.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ActionPanel } from "../../src/mail/Reading/ActionPanel.js";

afterEach(cleanup);

describe("ActionPanel: the question said once", () => {
  it("a note that repeats the toolbar name is hidden from the reader", () => {
    const { container } = render(
      <ActionPanel
        label="Keep time?"
        items={[
          { note: "Keep time?", keep: true },
          { id: "cancel", label: "Cancel" },
        ]}
      />,
    );
    expect(screen.getByRole("toolbar", { name: "Keep time?" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
    const note = container.querySelector(".oh-actionpanel-note");
    expect(note).not.toBeNull();
    expect(note?.getAttribute("aria-hidden")).toBe("true");
    expect(note?.textContent).toBe("Keep time?");
  });

  it("a note that says something else stays said", () => {
    const { container } = render(
      <ActionPanel label="Actions" items={[{ note: "2 of 5" }, { id: "cancel", label: "Cancel" }]} />,
    );
    const note = container.querySelector(".oh-actionpanel-note");
    expect(note).not.toBeNull();
    expect(note?.hasAttribute("aria-hidden")).toBe(false);
    expect(note?.textContent).toBe("2 of 5");
  });
});

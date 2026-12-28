/** @vitest-environment jsdom */
/**
 * DONE SAYS WHAT IT COVERS: the turn button's name is "Done" alone, so its full tip ("Mark this conversation done
 * (three unread)") must arrive as its description and its data tip, not only under the pointer.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RowVerbs } from "../../src/mail/Lists/RowVerbs.js";
import type { RowPlaceVerb, RowTurn } from "../../src/mail/Lists/Row.js";

afterEach(cleanup);

const places: readonly RowPlaceVerb[] = [
  { id: "p", icon: "folder", label: "File", tip: "File this message", onPress: () => {} },
];

const turn = (tip: string): RowTurn => ({
  label: "Done",
  tip,
  icon: "check",
  onPress: vi.fn(),
});

describe("the done verb's reach", () => {
  it("the turn button carries its full tip as description and data tip", () => {
    const tip = "Mark this conversation done (three unread)";
    render(<RowVerbs places={places} turn={turn(tip)} />);
    const button = screen.getByRole("button", { name: "Done" });
    expect(button.getAttribute("aria-description")).toBe(tip);
    expect(button.getAttribute("data-tip")).toBe(tip);
  });

  it("a tip equal to the label says nothing more, and the filing tip still arrives", () => {
    render(<RowVerbs places={places} turn={turn("Done")} />);
    const button = screen.getByRole("button", { name: "Done" });
    expect(button.hasAttribute("aria-description")).toBe(false);
    expect(button.getAttribute("data-tip")).toBe("Done");
    const filing = screen.getByRole("button", { name: "File" });
    expect(filing.getAttribute("aria-description")).toBe("File this message");
    expect(filing.getAttribute("data-tip")).toBe("File this message");
  });
});

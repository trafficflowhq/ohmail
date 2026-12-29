/** @vitest-environment jsdom */
/**
 * When the window narrows and a folded verb's button is taken away, the keyboard must not fall to the
 * page body: the place goes to the More button that now holds that verb.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ActionPanel } from "../../src/mail/Reading/ActionPanel.js";

afterEach(cleanup);

const tools = [
  { id: "reply", label: "Reply" },
  { id: "reply_all", label: "Reply all" },
];
const reply = { id: "reply", label: "Reply" };
const more = { label: "More", behind: true };

describe("narrowing the window keeps the keyboard on More", () => {
  it("a verb taken into the menu gives its place to the More button", () => {
    const { rerender } = render(<ActionPanel label="Tools" onFold={() => {}} items={tools} more={more} />);
    screen.getByRole("button", { name: "Reply all" }).focus();
    rerender(<ActionPanel label="Tools" onFold={() => {}} items={[reply]} more={more} />);
    const moreButton = screen.getByRole("button", { name: "More" });
    expect(document.activeElement).toBe(moreButton);
    expect(moreButton.getAttribute("aria-expanded")).toBe("false");
  });

  it("a verb that stays keeps its place", () => {
    const { rerender } = render(<ActionPanel label="Tools" onFold={() => {}} items={tools} more={more} />);
    const replyButton = screen.getByRole("button", { name: "Reply" });
    replyButton.focus();
    rerender(<ActionPanel label="Tools" onFold={() => {}} items={[reply]} more={more} />);
    expect(replyButton.isConnected).toBe(true);
    expect(document.activeElement).toBe(replyButton);
  });
});

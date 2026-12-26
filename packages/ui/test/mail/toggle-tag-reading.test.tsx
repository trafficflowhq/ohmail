/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { SettingLine } from "../../src/mail/Settings/SettingLine.js";

afterEach(cleanup);

/** Resolve the texts an element points at by id, in the order it lists them. */
function describedTexts(element: HTMLElement): string[] {
  const ids = (element.getAttribute("aria-describedby") ?? "").split(" ").filter(Boolean);
  return ids.map((id) => document.getElementById(id)?.textContent ?? "");
}

describe("a toggle row with a visible tag", () => {
  it("reads the tag to the switch, and the group stays free of notes", () => {
    render(<SettingLine label="Notifications" tag="This device" toggle={{ on: true }} />);
    const toggle = screen.getByRole("switch", { name: "Notifications" });
    toggle.focus();
    expect(toggle).toBe(document.activeElement);
    expect(describedTexts(toggle)).toEqual(["This device"]);
    const group = screen.getByRole("group", { name: "Notifications" });
    expect(group.getAttribute("aria-describedby")).toBeNull();
  });

  it("puts the description before the tag, and drops both when they go", () => {
    const view = (tag?: string) => (
      <SettingLine label="Notifications" tag={tag} description="Local alerts too" toggle={{ on: true }} />
    );
    const { rerender } = render(view("This device"));
    const toggle = screen.getByRole("switch", { name: "Notifications" });
    expect(describedTexts(toggle)).toEqual(["Local alerts too", "This device"]);
    rerender(view(undefined));
    const again = screen.getByRole("switch", { name: "Notifications" });
    expect(describedTexts(again)).toEqual(["Local alerts too"]);
  });
});

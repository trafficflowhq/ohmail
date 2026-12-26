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

describe("a switch row says each note once", () => {
  it("puts the notes only on the switch, not also on the group", () => {
    render(
      <>
        <p id="device">This device</p>
        <SettingLine
          label="Use tags"
          describedBy="device"
          description="Keep mail together"
          toggle={{ on: true }}
        />
      </>,
    );
    const group = screen.getByRole("group", { name: "Use tags" });
    expect(group.getAttribute("aria-describedby")).toBeNull();
    const toggle = screen.getByRole("switch", { name: "Use tags" });
    expect(describedTexts(toggle)).toEqual(["This device", "Keep mail together"]);
  });

  it("without a switch the group keeps both notes in order", () => {
    const view = (withToggle: boolean) => (
      <>
        <p id="device">This device</p>
        <SettingLine
          label="Use tags"
          describedBy="device"
          description="Keep mail together"
          toggle={withToggle ? { on: true } : undefined}
        />
      </>
    );
    const { rerender } = render(view(true));
    rerender(view(false));
    const group = screen.getByRole("group", { name: "Use tags" });
    expect(describedTexts(group)).toEqual(["This device", "Keep mail together"]);
    expect(screen.queryByRole("switch", { name: "Use tags" })).toBeNull();
  });
});

/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { RailFoot } from "@ohmail/ui/mail";
import type { RailFootModel } from "../../src/frame/rail-model.js";

type Tool = NonNullable<RailFootModel["tools"]>[number];

afterEach(cleanup);

const commandTool = (dialogOpen?: boolean): Tool => ({
  id: "palette",
  icon: "command",
  label: "Command palette · Ctrl k",
  keyHint: "Ctrl k",
  dialogOpen,
});

const lightTool: Tool = {
  id: "scheme",
  icon: "sun",
  label: "Light",
};

const foot = (tools: readonly Tool[]) => <RailFoot tools={tools} />;

describe("rail key signal", () => {
  it("says dialog and its open state on the command palette button", () => {
    const { rerender } = render(foot([commandTool(false), lightTool]));
    const command = screen.getByRole("button", { name: "Command palette · Ctrl k" });
    expect(command.getAttribute("aria-haspopup")).toBe("dialog");
    expect(command.getAttribute("aria-expanded")).toBe("false");

    rerender(foot([commandTool(true), lightTool]));
    expect(command.getAttribute("aria-expanded")).toBe("true");

    rerender(foot([commandTool(false), lightTool]));
    expect(command.getAttribute("aria-expanded")).toBe("false");
  });

  it("says no popup state for a tool that opens no dialog", () => {
    render(foot([commandTool(false), lightTool]));
    const light = screen.getByRole("button", { name: "Light" });
    expect(light.hasAttribute("aria-haspopup")).toBe(false);
    expect(light.hasAttribute("aria-expanded")).toBe(false);
  });
});

/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { RailFoot, type RailFootTool } from "../../src/mail/index.js";

afterEach(cleanup);

const palette: RailFootTool = { icon: "command", label: "Command" };

const schemeTool = (icon: "sun" | "moon" | "desktop", label: string): RailFootTool => ({
  id: "scheme",
  icon,
  label,
});

const foot = (tools: readonly RailFootTool[]) => <RailFoot tools={tools} />;

describe("sun seat", () => {
  it("keeps keyboard focus on the scheme switch as light becomes dark and dark becomes auto", () => {
    const { rerender } = render(foot([palette, schemeTool("sun", "Light")]));
    const light = screen.getByRole("button", { name: "Light" });
    light.focus();
    expect(document.activeElement).toBe(light);

    rerender(foot([palette, schemeTool("moon", "Dark")]));
    const dark = screen.getByRole("button", { name: "Dark" });
    expect(document.activeElement).toBe(dark);
    /* The same button that held focus: its name and sign changed, the seat did not. */
    expect(dark).toBe(light);

    rerender(foot([palette, schemeTool("desktop", "Auto")]));
    const auto = screen.getByRole("button", { name: "Auto" });
    expect(document.activeElement).toBe(auto);
    expect(auto).toBe(light);
  });

  it("leaves the command palette tool focused when the scheme tool beside it changes sign", () => {
    const { rerender } = render(foot([palette, schemeTool("moon", "Dark")]));
    const command = screen.getByRole("button", { name: "Command" });
    command.focus();
    expect(document.activeElement).toBe(command);

    rerender(foot([palette, schemeTool("sun", "Light")]));
    expect(document.activeElement).toBe(command);
    expect(command).toBe(screen.getByRole("button", { name: "Command" }));
  });
});

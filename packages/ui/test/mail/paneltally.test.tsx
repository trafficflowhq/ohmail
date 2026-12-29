/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { SettingsHead } from "../../src/mail/Settings/SettingsHead.js";

afterEach(cleanup);

describe("SettingsHead count", () => {
  it("speaks the current count beside the heading, and the new one when it changes", () => {
    const { rerender } = render(<SettingsHead title="Rules" count="12" />);
    expect(screen.getByRole("heading", { level: 1, name: "Rules", description: "12" })).toBeTruthy();
    rerender(<SettingsHead title="Rules" count="0" />);
    expect(screen.getByRole("heading", { level: 1, name: "Rules", description: "0" })).toBeTruthy();
  });

  it("stays named alone when the count goes away", () => {
    const { rerender } = render(<SettingsHead title="Rules" count="12" />);
    rerender(<SettingsHead title="Rules" />);
    const heading = screen.getByRole("heading", { level: 1, name: "Rules" });
    expect(heading.getAttribute("aria-describedby")).toBeNull();
  });
});

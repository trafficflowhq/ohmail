/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { SettingsSheet } from "../../src/mail/index.js";

afterEach(cleanup);

describe("SettingsSheet, a load failure said once", () => {
  it("with an alert has no polite ancestor, so the update is announced one way only", () => {
    const { rerender, container } = render(<SettingsSheet title="About">lines</SettingsSheet>);
    rerender(
      <SettingsSheet title="About" wants={{ word: "Not read", line: "Offline", alert: true }}>
        lines
      </SettingsSheet>,
    );
    const alerts = container.querySelectorAll('[role="alert"]');
    expect(alerts).toHaveLength(1);
    expect(alerts[0].textContent).toContain("Not read");
    expect(alerts[0].textContent).toContain("Offline");
    expect(alerts[0].closest('[aria-live="polite"]')).toBeNull();
  });

  it("without an alert keeps the wrapper polite, holding what the sheet then wants", () => {
    const { rerender, container } = render(<SettingsSheet title="About">lines</SettingsSheet>);
    const said = container.querySelector(".oh-settingssheet-said");
    expect(said?.textContent).toBe("");
    rerender(
      <SettingsSheet title="About" wants={{ word: "Not read", line: "Offline", alert: true }}>
        lines
      </SettingsSheet>,
    );
    rerender(
      <SettingsSheet title="About" wants={{ word: "Checking" }}>
        lines
      </SettingsSheet>,
    );
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.querySelector(".oh-settingssheet-said")).toBe(said);
    expect(said?.getAttribute("aria-live")).toBe("polite");
    expect(said?.textContent).toContain("Checking");
  });
});

/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { PaneRow } from "../../src/settings/PaneRow.js";
import type { PaneSummary, SettingsPane } from "../../src/settings/contract.js";
import { TextProvider } from "../../src/text/index.js";

afterEach(cleanup);

function drawn(summary: PaneSummary) {
  const pane = {
    id: "calaccounts",
    group: "calendar",
    icon: "calendar",
    useSummary: () => summary,
  } as unknown as SettingsPane;
  render(
    <TextProvider locale="en" timeZone="UTC" messages={{}}>
      <PaneRow pane={pane} name="Calendar accounts" open={false} onOpen={() => {}} />
    </TextProvider>,
  );
  return screen.getByRole("button", { name: "Calendar accounts" });
}

function said(entry: HTMLElement): string {
  return (entry.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .map((id) => document.getElementById(id)?.textContent ?? "")
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

describe("the calendar accounts row says its count beside its sync state", () => {
  it("speaks the count before the state and detail, and keeps the count as its time", () => {
    const entry = drawn({ count: "4", value: "In sync", detail: "CalDAV" });
    expect(said(entry)).toMatch(/^4\s+In sync · CalDAV$/);
    expect(entry.querySelector("time")?.textContent).toBe("4");
  });

  it("with no count says only the state and shows no time", () => {
    const entry = drawn({ value: "Off" });
    expect(said(entry)).toMatch(/^Off$/);
    expect(entry.querySelector("time")).toBeNull();
  });
});

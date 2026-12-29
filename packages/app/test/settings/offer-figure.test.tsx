/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { PaneRow } from "../../src/settings/PaneRow.js";
import type { PaneSummary, SettingsPane } from "../../src/settings/contract.js";
import { TextProvider } from "../../src/text/index.js";

afterEach(cleanup);

function drawn(summary: PaneSummary, id: SettingsPane["id"] = "calmail") {
  const pane = {
    id,
    group: "calendar",
    icon: "frommail",
    useSummary: () => summary,
  } as unknown as SettingsPane;
  render(
    <TextProvider locale="en" timeZone="UTC" messages={{}}>
      <PaneRow pane={pane} name="Mail and calendar" open={false} onOpen={() => {}} />
    </TextProvider>,
  );
  return screen.getByRole("button", { name: "Mail and calendar" });
}

function said(entry: HTMLElement): string {
  return (entry.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .map((id) => document.getElementById(id)?.textContent ?? "")
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

describe("a calendar entry speaks its count from the time in its description", () => {
  it("for the mail offers row says the count, the state and the detail", () => {
    const entry = drawn({ count: "3", value: "On", detail: "Offered" });
    expect(said(entry)).toBe("3 On · Offered");
    expect(entry.querySelector("time")?.textContent).toBe("3");
  });

  it("with the count alone says the count and keeps no second line", () => {
    const entry = drawn({ count: "3" });
    expect(said(entry)).toBe("3");
    expect(entry.querySelector(".oh-row-second")).toBeNull();
  });

  it("for the accounts row says the count once, in the old order", () => {
    const entry = drawn({ count: "4", value: "In sync", detail: "CalDAV" }, "calaccounts");
    expect(said(entry)).toBe("4 In sync · CalDAV");
  });
});

/** @vitest-environment jsdom */
/**
 * THE REPORT'S ROOM ON A PHONE. The frame keeps the end of Ohbox above a report that acts, by the height the report
 * hands it. It hands it only while a report there acts, and writes it again only when it changes: the frame's every
 * row reads it, so each write restyles them all.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { Menu } from "@ohmail/ui/base";
import { measureReport } from "../../src/frame/ReportHost.js";

const settle = () => new Promise<void>((done) => setTimeout(done, 0));

function foot(): { frame: HTMLDivElement; report: HTMLDivElement; writes: string[] } {
  const frame = document.createElement("div");
  const report = document.createElement("div");
  frame.append(report);
  document.body.append(frame);
  Object.defineProperty(report, "offsetHeight", { get: () => (report.childElementCount > 0 ? 48 : 0) });
  const writes: string[] = [];
  const set = frame.style.setProperty.bind(frame.style);
  vi.spyOn(frame.style, "setProperty").mockImplementation((name, value) => {
    writes.push(`${name} ${value}`);
    set(name, value);
  });
  return { frame, report, writes };
}

const said = (text: string, acts: boolean): HTMLElement => {
  const it = document.createElement("div");
  it.innerHTML = acts
    ? `<span>${text}</span><button data-report-action="">Undo</button>`
    : `<span>${text}</span>`;
  return it;
};

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe("the report's room on a phone", () => {
  it("is handed to the frame while a report acts, once for each height, and taken back when none acts", async () => {
    const { frame, report, writes } = foot();
    const stop = measureReport(report);
    expect(frame.style.getPropertyValue("--fr-report-height"), "no report stands").toBe("");
    report.append(said("Saved", false));
    await settle();
    expect(frame.style.getPropertyValue("--fr-report-height"), "a report that does not act").toBe("");
    report.replaceChildren(said("Archived", true));
    await settle();
    expect(frame.style.getPropertyValue("--fr-report-height")).toBe("48px");
    report.replaceChildren(said("Archived again", true));
    await settle();
    expect(writes, "a report drawn anew at the same height").toEqual(["--fr-report-height 48px"]);
    report.replaceChildren();
    await settle();
    expect(frame.style.getPropertyValue("--fr-report-height")).toBe("");
    stop?.();
  });
});

it("moves the report above the selected letter only while they overlap", async () => {
  const { frame, report } = foot();
  const row = document.createElement("div");
  row.className = "oh-row";
  row.setAttribute("data-cursor", "");
  frame.append(row);
  vi.spyOn(row, "getBoundingClientRect").mockReturnValue(new DOMRect(20, 580, 320, 80));
  vi.spyOn(report, "getBoundingClientRect").mockReturnValue(new DOMRect(20, 590, 320, 48));
  const stop = measureReport(report);
  report.append(said("Moved", true));
  await settle();
  expect(parseFloat(report.style.marginBottom)).toBeGreaterThan(58);
  report.replaceChildren();
  await settle();
  expect(report.style.marginBottom).toBe("");
  stop?.();

  frame.dataset.rail = "wide";
  const columns = document.createElement("div");
  columns.className = "fr-columns";
  columns.innerHTML = '<div class="fr-main"><div class="fr-reading"></div></div>';
  frame.prepend(columns);
  report.append(said("Moved", true));
  const stopReader = measureReport(report);
  expect(report.hasAttribute("data-reader")).toBe(true);
  stopReader?.();
});

it("lies under a menu that opens after it, and over one it comes later than", async () => {
  const { report } = foot();
  const stop = measureReport(report);
  report.append(said("Queued in Later", true));
  await settle();
  const menu = (open: boolean) => (
    <Menu open={open} label="Letter" onClose={() => undefined} children={null} />
  );
  const view = render(menu(true));
  expect(report.hasAttribute("data-under-layer")).toBe(true);
  report.replaceChildren(said("Copied", false));
  await settle();
  expect(report.hasAttribute("data-under-layer")).toBe(false);
  view.rerender(menu(false));
  stop?.();
});

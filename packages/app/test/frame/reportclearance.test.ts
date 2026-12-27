/** @vitest-environment jsdom */
/**
 * THE CURRENT LETTER STAYS CLEAR OF THE REPORT AT ANY TEXT SIZE. The rects come in viewport px while the margin is
 * written in the page's CSS px, so the lift is measured in CSS px and not in the rect's own units.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { measureReport } from "../../src/frame/ReportHost.js";

afterEach(() => {
  document.body.replaceChildren();
  document.documentElement.style.removeProperty("--ui-zoom");
  vi.restoreAllMocks();
});

function stamped(z: number): { frame: HTMLDivElement; report: HTMLDivElement; stop: () => void } {
  document.documentElement.style.setProperty("--ui-zoom", String(z));
  const frame = document.createElement("div");
  const row = document.createElement("div");
  row.className = "oh-row";
  row.setAttribute("data-cursor", "");
  const report = document.createElement("div");
  report.append(document.createElement("span"));
  report.lastElementChild!.textContent = "Saved";
  frame.append(row, report);
  document.body.append(frame);
  const at = (rect: [number, number, number, number]) =>
    new DOMRect(rect[0] * z, rect[1] * z, rect[2] * z, rect[3] * z);
  vi.spyOn(row, "getBoundingClientRect").mockImplementation(() => at([20, 540, 320, 78]));
  vi.spyOn(report, "getBoundingClientRect").mockImplementation(() => at([20, 570, 320, 70]));
  const stop = measureReport(report);
  return { frame, report, stop: () => stop?.() };
}

describe("the report's clearance under a text size", () => {
  it("lifts the same CSS gap at a smaller and a larger text size", () => {
    for (const z of [0.9, 1.25]) {
      const { report, stop } = stamped(z);
      expect(parseFloat(report.style.marginBottom), `margin at zoom ${z}`).toBeCloseTo(108, 1);
      stop();
    }
  });

  it("lifts the same at the default size", () => {
    const { report, stop } = stamped(1);
    expect(parseFloat(report.style.marginBottom)).toBeCloseTo(108, 1);
    stop();
  });
});

/** @vitest-environment jsdom */
import { expect, it, vi } from "vitest";
import { measureReport } from "../../src/frame/ReportHost.js";

it("sets the height and colour of the report band without a style read between them", () => {
  const frame = document.createElement("div");
  frame.dataset.rail = "words";
  frame.innerHTML = `<div class="fr-columns"><div class="fr-main"><div class="fr-list">
    <div class="ob-scroll" style="background-color: white"></div>
  </div></div></div><div class="fr-report">Moved</div>`;
  document.body.append(frame);
  const list = frame.querySelector<HTMLElement>(".fr-list")!;
  const report = frame.querySelector<HTMLElement>(".fr-report")!;
  Object.defineProperty(list, "offsetParent", { value: frame });
  Object.defineProperty(list, "offsetWidth", { value: 320 });
  Object.defineProperty(report, "offsetParent", { value: frame });
  Object.defineProperty(report, "offsetHeight", { value: 48 });
  const style = window.getComputedStyle;
  const reads: string[] = [];
  const spy = vi.spyOn(window, "getComputedStyle").mockImplementation((el) => {
    if (
      frame.style.getPropertyValue("--fr-report-band") &&
      !frame.style.getPropertyValue("--fr-report-band-ground")
    )
      reads.push(el.className);
    return style(el);
  });
  const stop = measureReport(report);
  try {
    expect(frame.style.getPropertyValue("--fr-report-band")).toBe("48px");
    expect(frame.style.getPropertyValue("--fr-report-band-ground")).toBe("rgb(255, 255, 255)");
    expect(reads).toHaveLength(0);
  } finally {
    stop();
    spy.mockRestore();
    frame.remove();
  }
});

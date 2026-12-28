/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Report } from "../../src/base/Feedback/Report.js";

afterEach(cleanup);

/** Two notices at once, as the frame draws them side by side. */
function twoNotices(first: () => void, second: () => void) {
  render(
    <>
      <Report kind="why" why="" act={{ label: "Dismiss", onPress: first }}>
        No connection
      </Report>
      <Report kind="why" why="" act={{ label: "Dismiss", onPress: second }}>
        Calendar unavailable
      </Report>
    </>,
  );
}

function settled() {
  return waitFor(() => {
    for (const p of document.querySelectorAll("p.oh-report-why"))
      expect(p.getAttribute("aria-hidden")).toBe(null);
  });
}

describe("which notice each dismissal closes", () => {
  it("every dismissal names the notice it closes, side by side", async () => {
    const first = vi.fn();
    const second = vi.fn();
    twoNotices(first, second);
    await settled();
    expect(screen.queryAllByRole("status")).toHaveLength(2);
    const one = screen.getByRole("button", { name: "Dismiss", description: "No connection" });
    const other = screen.getByRole("button", { name: "Dismiss", description: "Calendar unavailable" });
    expect(one).not.toBe(other);
  });

  it("pressing one leaves the other untouched", async () => {
    const first = vi.fn();
    const second = vi.fn();
    twoNotices(first, second);
    await settled();
    const other = screen.getByRole("button", { name: "Dismiss", description: "Calendar unavailable" });
    fireEvent.click(other);
    expect(second).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();
    expect(screen.queryAllByRole("status")).toHaveLength(2);
  });
});

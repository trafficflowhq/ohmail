/** @vitest-environment jsdom */
/**
 * Two columns becoming one must not pull the keys off the open letter's own control: focus a control inside the
 * reading column, narrow the window, and that control keeps them while the column becomes the dialog. Focus on
 * the list at the same moment belongs to the dialog, the reading column, itself.
 */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Columns } from "../../src/frame/Columns.js";
import type { WindowFacts } from "../../src/frame/contract.js";
import { layoutPlan } from "../../src/frame/layout-plan.js";

const at = (width: number, pointer: WindowFacts["pointer"]): WindowFacts => ({
  width,
  height: 800,
  pointer,
  posture: "flat",
  reducedMotion: false,
});

const labels = { list: "Mail", reading: "Reading", railWidth: "Rail", listWidth: "List" };

function draw(width: number) {
  return (
    <Columns
      plan={layoutPlan(at(width, "fine"))}
      rail={null}
      list={<button>List</button>}
      listKeys={false}
      reading={<button>Details</button>}
      wide={null}
      above={null}
      labels={labels}
      passive
    />
  );
}

afterEach(cleanup);

describe("the keys stay on the open letter's control", () => {
  it("a focused control inside the reading column keeps them when two columns become one", () => {
    const { rerender } = render(draw(700));
    const details = screen.getByRole("button", { name: "Details" });
    act(() => details.focus());
    rerender(draw(699));
    expect(details.isConnected).toBe(true);
    expect(document.activeElement).toBe(details);
    expect(screen.getByRole("dialog", { name: "Reading" }).contains(details)).toBe(true);
  });

  it("focus on the list at the narrow move lands on the reading dialog itself", () => {
    const { rerender } = render(draw(700));
    const list = screen.getByRole("button", { name: "List" });
    act(() => list.focus());
    rerender(draw(699));
    expect(document.activeElement).toBe(screen.getByRole("dialog", { name: "Reading" }));
  });
});

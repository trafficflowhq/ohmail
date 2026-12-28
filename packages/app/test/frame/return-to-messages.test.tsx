/** @vitest-environment jsdom */
/**
 * In one column the letter covers the list. When the letter closes and the button that opened it is gone —
 * replaced in the list while the letter was open — the keys must land on the list region, not on nothing.
 */
import type { ReactNode } from "react";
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

const labels = { list: "Messages", reading: "Reading", railWidth: "Rail", listWidth: "List" };

function draw(list: ReactNode, reading: ReactNode) {
  return (
    <Columns
      plan={layoutPlan(at(699, "fine"))}
      rail={null}
      list={list}
      listKeys={false}
      reading={reading}
      wide={null}
      above={null}
      labels={labels}
      passive
    />
  );
}

const listWith = (name: string) => <button key={name}>{name}</button>;
const details = <button>Details</button>;

afterEach(cleanup);

describe("closing a letter on one column returns the keys", () => {
  it("to the list region when the opener was replaced while it was open", () => {
    const { rerender, container } = render(draw(listWith("First"), null));
    const first = container.querySelector<HTMLButtonElement>("button");
    act(() => first?.focus());
    rerender(draw(listWith("First"), details));
    rerender(draw(listWith("Second"), details));
    rerender(draw(listWith("Second"), null));
    expect(screen.getByRole("region", { name: "Messages" })).toBe(document.activeElement);
  });

  it("to the same opener when it survives, and never on the first paint", () => {
    const { rerender, container } = render(draw(listWith("First"), null));
    expect(document.activeElement).toBe(document.body);
    const first = container.querySelector<HTMLButtonElement>("button");
    act(() => first?.focus());
    rerender(draw(listWith("First"), details));
    rerender(draw(listWith("First"), null));
    expect(document.activeElement).toBe(first);
  });
});

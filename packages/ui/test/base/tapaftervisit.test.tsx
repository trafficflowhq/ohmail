/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { guardRepeatPress } from "../../src/base/Overlays/repeat-press.js";

afterEach(cleanup);
afterEach(() => vi.useRealTimers());

function Pressed({ second }: { second: () => void }) {
  return (
    <>
      <button onClick={(event) => guardRepeatPress(event)}>Check mail</button>
      <button onClick={second}>Pull new mail</button>
    </>
  );
}

const press = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }), { detail: 1, clientX: 24, clientY: 40 });

describe("the repeat guard after a browser visit", () => {
  it("leaving and coming back lets the first tap reach the button that came up", () => {
    vi.useFakeTimers();
    const second = vi.fn();
    render(<Pressed second={second} />);
    press("Check mail");
    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    press("Pull new mail");
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("without a visit the immediate second press at the same spot stays cancelled", () => {
    vi.useFakeTimers();
    const second = vi.fn();
    render(<Pressed second={second} />);
    press("Check mail");
    press("Pull new mail");
    expect(second).not.toHaveBeenCalled();
  });
});

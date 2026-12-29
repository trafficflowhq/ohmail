/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Switcher } from "../../src/mail/index.js";

afterEach(cleanup);

const mail = { word: "ohmail", label: "ohmail" };
const cal = { word: "ohcal", label: "ohcal" };

/** Press Enter the way a browser does: a click follows only an uncancelled keydown. */
function enter(el: HTMLElement, repeat: boolean) {
  const uncancelled = fireEvent.keyDown(el, { key: "Enter", repeat });
  if (uncancelled) fireEvent.click(el, { detail: 0 });
  return uncancelled;
}

/** A round switch whose host keeps the current product in state, as the app does. */
function RoundHost({ onSwitch }: { onSwitch: (to: "mail" | "cal") => void }) {
  const [current, setCurrent] = useState<"mail" | "cal">("mail");
  return (
    <Switcher
      kind="round"
      label="Mail or Calendar"
      current={current}
      mail={mail}
      cal={cal}
      onSwitch={(to) => {
        onSwitch(to);
        setCurrent(to);
      }}
    />
  );
}

describe("a held Enter on the switcher", () => {
  it("the round button switches once: the repeat keydown is cancelled", () => {
    const onSwitch = vi.fn();
    render(<RoundHost onSwitch={onSwitch} />);
    screen.getByRole("button", { name: "ohcal" }).focus();
    expect(enter(document.activeElement as HTMLElement, false)).toBe(true);
    expect(enter(document.activeElement as HTMLElement, true)).toBe(false);
    expect(onSwitch).toHaveBeenCalledTimes(1);
    expect(onSwitch).toHaveBeenCalledWith("cal");
    expect((document.activeElement as HTMLElement).getAttribute("aria-label")).toBe("ohmail");
  });

  it("the paired button cancels a repeat Enter and still takes the menu key", () => {
    const onSwitch = vi.fn();
    const onWindowMenu = vi.fn();
    render(
      <Switcher
        kind="pair"
        label="Mail or Calendar"
        current="mail"
        mail={mail}
        cal={cal}
        onSwitch={onSwitch}
        onWindowMenu={onWindowMenu}
      />,
    );
    const half = screen.getByRole("button", { name: "ohcal" });
    half.focus();
    expect(enter(half, true)).toBe(false);
    expect(onSwitch).not.toHaveBeenCalled();
    expect(onWindowMenu).not.toHaveBeenCalled();
    expect(fireEvent.keyDown(half, { key: `F${10}`, shiftKey: true })).toBe(false);
    expect(onWindowMenu).toHaveBeenCalledTimes(1);
    expect(onWindowMenu.mock.calls[0]?.[0]).toBe("cal");
    expect(onSwitch).not.toHaveBeenCalled();
  });
});

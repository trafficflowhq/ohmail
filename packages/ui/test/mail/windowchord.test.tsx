/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Switcher } from "../../src/mail/index.js";

afterEach(cleanup);

const mail = { word: "ohmail", label: "ohmail" };
const cal = { word: "ohcal", label: "ohcal" };

/** Spies the window menu and keeps a snapshot of every key event's words and target while they still stand. */
function windowMenuSpy() {
  const seen: { key: string; currentTarget: EventTarget | null }[] = [];
  const spy = vi.fn((_to: string, event: { key: string; currentTarget: EventTarget | null }) => {
    seen.push({ key: event.key, currentTarget: event.currentTarget });
  });
  return { spy, seen };
}

describe("Switcher opens the window menu by key", () => {
  it("the round button takes the menu key code and opens the window menu for the calendar", () => {
    const { spy, seen } = windowMenuSpy();
    const onSwitch = vi.fn();
    render(
      <Switcher
        kind="round"
        label="Mail or Calendar"
        current="mail"
        mail={mail}
        cal={cal}
        onSwitch={onSwitch}
        onWindowMenu={spy}
      />,
    );
    const button = screen.getByRole("button", { name: "ohcal" });
    button.focus();
    expect(fireEvent.keyDown(button, { key: `F${10}`, shiftKey: true })).toBe(false);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]?.[0]).toBe("cal");
    expect(seen.map((event) => event.key)).toEqual([`F${10}`]);
    expect(seen.map((event) => event.currentTarget)).toEqual([button]);
    expect(onSwitch).not.toHaveBeenCalled();
  });

  it("the paired button takes the menu key the operating system sends", () => {
    const { spy, seen } = windowMenuSpy();
    const onSwitch = vi.fn();
    render(
      <Switcher
        kind="pair"
        label="Mail or Calendar"
        current="mail"
        mail={mail}
        cal={cal}
        onSwitch={onSwitch}
        onWindowMenu={spy}
      />,
    );
    const half = screen.getByRole("button", { name: "ohcal" });
    half.focus();
    expect(fireEvent.keyDown(half, { key: "ContextMenu" })).toBe(false);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]?.[0]).toBe("cal");
    expect(seen.map((event) => event.key)).toEqual(["ContextMenu"]);
    expect(seen.map((event) => event.currentTarget)).toEqual([half]);
    expect(onSwitch).not.toHaveBeenCalled();
  });

  it("a repeated menu key opens nothing, and a plain click still switches", () => {
    const spy = vi.fn();
    const onSwitch = vi.fn();
    render(
      <Switcher
        kind="pair"
        label="Mail or Calendar"
        current="mail"
        mail={mail}
        cal={cal}
        onSwitch={onSwitch}
        onWindowMenu={spy}
      />,
    );
    const half = screen.getByRole("button", { name: "ohcal" });
    half.focus();
    fireEvent.keyDown(half, { key: "ContextMenu", repeat: true });
    expect(spy).not.toHaveBeenCalled();
    fireEvent.click(half);
    expect(onSwitch).toHaveBeenCalledTimes(1);
    expect(onSwitch).toHaveBeenCalledWith("cal");
    expect(spy).not.toHaveBeenCalled();
  });
});

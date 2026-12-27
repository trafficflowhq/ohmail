/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { contextTrigger, mailContextTrigger, MENU_KEY } from "../../src/base/Overlays/menu-place.js";

afterEach(cleanup);

describe("the menu key while it is held", () => {
  it("opens once on the plain control: repeats of the held key are taken and ignored", () => {
    const openPlain = vi.fn();
    const openMail = vi.fn();
    render(
      <>
        <div role="button" tabIndex={0} aria-label="Mail row" {...mailContextTrigger(openMail)} />
        <div role="button" tabIndex={0} aria-label="Plain row" {...contextTrigger(openPlain)} />
      </>,
    );
    const mail = screen.getByRole("button", { name: "Mail row" });
    const plain = screen.getByRole("button", { name: "Plain row" });
    expect(fireEvent.keyDown(plain, { key: MENU_KEY, shiftKey: true })).toBe(false);
    expect(fireEvent.keyDown(plain, { key: MENU_KEY, shiftKey: true, repeat: true })).toBe(false);
    expect(fireEvent.keyDown(plain, { key: MENU_KEY, shiftKey: true, repeat: true })).toBe(false);
    expect(openPlain).toHaveBeenCalledTimes(1);
    expect(openPlain).toHaveBeenCalledWith(plain);
    expect(fireEvent.keyDown(mail, { key: "ContextMenu", repeat: true })).toBe(false);
    expect(openMail).not.toHaveBeenCalled();
  });

  it("a fresh context menu on the mail control opens once with the control as both arguments", () => {
    const openMail = vi.fn();
    render(<div role="button" tabIndex={0} aria-label="Mail row" {...mailContextTrigger(openMail)} />);
    const mail = screen.getByRole("button", { name: "Mail row" });
    expect(fireEvent.keyDown(mail, { key: "ContextMenu" })).toBe(false);
    expect(openMail).toHaveBeenCalledTimes(1);
    expect(openMail).toHaveBeenCalledWith(mail, mail);
  });
});

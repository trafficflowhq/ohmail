/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { contextTrigger, mailContextTrigger, MENU_KEY } from "../../src/base/Overlays/menu-place.js";

afterEach(cleanup);

describe("the menu's key with other modifiers", () => {
  it("Control or Alt with it are left alone, on mail and elsewhere", () => {
    const openMail = vi.fn();
    const openPlain = vi.fn();
    render(
      <>
        <div role="button" tabIndex={0} aria-label="Mail row" {...mailContextTrigger(openMail)} />
        <div role="button" tabIndex={0} aria-label="Plain row" {...contextTrigger(openPlain)} />
      </>,
    );
    const mail = screen.getByRole("button", { name: "Mail row" });
    const plain = screen.getByRole("button", { name: "Plain row" });
    expect(fireEvent.keyDown(mail, { key: MENU_KEY, ctrlKey: true, shiftKey: true })).toBe(true);
    expect(fireEvent.keyDown(plain, { key: MENU_KEY, altKey: true, shiftKey: true })).toBe(true);
    expect(openMail).not.toHaveBeenCalled();
    expect(openPlain).not.toHaveBeenCalled();
  });

  it("Shift alone with it on the mail control still opens with the div as anchor and opener", () => {
    const openMail = vi.fn();
    render(<div role="button" tabIndex={0} aria-label="Mail row" {...mailContextTrigger(openMail)} />);
    const mail = screen.getByRole("button", { name: "Mail row" });
    expect(fireEvent.keyDown(mail, { key: MENU_KEY, shiftKey: true })).toBe(false);
    expect(openMail).toHaveBeenCalledTimes(1);
    expect(openMail).toHaveBeenCalledWith(mail, mail);
  });
});

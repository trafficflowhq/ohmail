/** @vitest-environment jsdom */
/**
 * The resurface time field is a keyboard stop: Tab and Shift+Tab walk it with the choices inside the menu, instead of
 * closing the menu on a Tab. Escape still closes, and nothing books by pressing Tab.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readerZone } from "@ohmail/app-logic/reader";
import { ResurfaceMenu } from "../../src/reader/actions/ResurfaceMenu.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import readerEn from "../../messages/reader.en.json" with { type: "json" };
import sharedEn from "../../messages/shared.en.json" with { type: "json" };

const EN: Messages = { ...readerEn, ...sharedEn };

beforeEach(() => {
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 10, 10, 8, 59));
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

function openMenu() {
  const act = vi.fn();
  const onClose = vi.fn();
  render(
    <TextProvider locale="en" messages={EN} timeZone={readerZone()}>
      <ResurfaceMenu phone={false} open onClose={onClose} anchor={{ current: document.body }} act={act} />
    </TextProvider>,
  );
  return { act, onClose };
}

const timeField = () => screen.getByLabelText("Time") as HTMLInputElement;

describe("the resurface time field with the keys", () => {
  it("Shift+Tab from Now reaches the time field, and Tab from it comes back", () => {
    const { act, onClose } = openMenu();
    const now = screen.getByRole("menuitem", { name: "Now" });
    now.focus();
    fireEvent.keyDown(now, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(timeField());
    expect(onClose).not.toHaveBeenCalled();
    expect(act).not.toHaveBeenCalled();
    fireEvent.keyDown(timeField(), { key: "Tab" });
    expect(document.activeElement).toBe(now);
    expect(onClose).not.toHaveBeenCalled();
    expect(act).not.toHaveBeenCalled();
  });

  it("keeps the keys inside the picker and still closes on Escape", () => {
    const { act, onClose } = openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Pick a date" }));
    const time = timeField();
    time.focus();
    fireEvent.keyDown(time, { key: "Tab" });
    const landed = document.activeElement as HTMLElement;
    expect(screen.getByRole("menu").contains(landed)).toBe(true);
    expect(landed).not.toBe(time);
    expect(act).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(landed, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

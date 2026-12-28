/** @vitest-environment jsdom */
/**
 * Back from the date picker leaves the keys on Pick a date, not on Now, so pressing Enter there cannot book the
 * letter straight away. A fresh opening still starts on Now.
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

function harness() {
  const act = vi.fn();
  const onClose = vi.fn();
  const anchor = { current: null as HTMLElement | null };
  const view = (open: boolean) => (
    <TextProvider locale="en" messages={EN} timeZone={readerZone()}>
      <button
        ref={(el) => {
          anchor.current = el;
        }}
      >
        open
      </button>
      <ResurfaceMenu phone={false} open={open} onClose={onClose} anchor={anchor} act={act} />
    </TextProvider>
  );
  render(view(true));
  return { act, onClose, rerender: view };
}

describe("Back from the date picker", () => {
  it("leaves the keys on Pick a date, not on Now", () => {
    const { act, onClose } = harness();
    const pick = screen.getByRole("menuitem", { name: "Pick a date" });
    pick.focus();
    fireEvent.click(pick);
    const back = screen.getByRole("menuitem", { name: "Back" });
    back.focus();
    fireEvent.click(back);
    expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Pick a date" }));
    expect(act).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("still opens fresh on Now", () => {
    const { rerender } = harness();
    rerender(false);
    rerender(true);
    expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Now" }));
  });
});

/** @vitest-environment jsdom */
/**
 * The stored hour changes while the menu stays open with the same spies: a dated press books the time on display,
 * and an untouched open menu never writes the old hour back over the newer stored one.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Mock } from "vitest";
import { dayAtIn, readerZone } from "@ohmail/app-logic/reader";
import { ResurfaceMenu } from "../../src/reader/actions/ResurfaceMenu.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import readerEn from "../../messages/reader.en.json" with { type: "json" };

const EN: Messages = { ...readerEn };

beforeEach(() => {
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
  /* Tuesday 10 November 2026, one minute before the hour, wherever the suite runs. */
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 10, 10, 8, 59));
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

type Spies = { act: Mock; onClose: Mock; store: Mock };

function menuFor(stored: string | null, p: Spies) {
  return (
    <TextProvider locale="en" messages={EN} timeZone={readerZone()}>
      <ResurfaceMenu
        phone={false}
        open
        onClose={p.onClose}
        anchor={{ current: document.body }}
        act={p.act}
        stored={stored}
        store={p.store}
      />
    </TextProvider>
  );
}

function openWith(stored: string | null) {
  const p: Spies = { act: vi.fn(), onClose: vi.fn(), store: vi.fn(async () => undefined) };
  const { rerender } = render(menuFor(stored, p));
  return { ...p, rerender };
}

const timeField = () => screen.getByLabelText("Time") as HTMLInputElement;

describe("an untouched menu in the small hours", () => {
  it("names this morning and its hour, books it, and keeps no hour", () => {
    vi.setSystemTime(new Date(2026, 10, 10, 1));
    const { act, store } = openWith("09:00");
    const first = screen.getByRole("menuitem", { name: /^This morning/ });
    expect(first.textContent).toBe("This morning09:00");
    fireEvent.click(first);
    expect(act.mock.calls).toEqual([[dayAtIn("2026-11-10", "09:00", readerZone()).iso]]);
    expect(store).not.toHaveBeenCalled();
  });
});

describe("a stored hour that changes while the menu is open", () => {
  it("books the displayed hour and stores nothing when the time was not touched", () => {
    const { act, onClose, store, rerender } = openWith("09:00");
    rerender(menuFor("11:00", { act, onClose, store }));
    expect(timeField().value).toBe("09:00");
    fireEvent.click(screen.getByRole("menuitem", { name: /Tomorrow/ }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(act).toHaveBeenCalledTimes(1);
    expect(act).toHaveBeenCalledWith(dayAtIn("2026-11-11", "09:00", readerZone()).iso);
    expect(store).not.toHaveBeenCalled();
  });

  it("books a new hour picked in the open menu and stores exactly that once", () => {
    const { act, onClose, store, rerender } = openWith("09:00");
    fireEvent.change(timeField(), { target: { value: "10:30" } });
    rerender(menuFor("11:00", { act, onClose, store }));
    expect(timeField().value).toBe("10:30");
    fireEvent.click(screen.getByRole("menuitem", { name: /Tomorrow/ }));
    expect(act).toHaveBeenCalledTimes(1);
    expect(act).toHaveBeenCalledWith(dayAtIn("2026-11-11", "10:30", readerZone()).iso);
    expect(store).toHaveBeenCalledTimes(1);
    expect(store).toHaveBeenCalledWith("10:30");
  });
});

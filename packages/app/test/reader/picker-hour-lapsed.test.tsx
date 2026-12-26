/** @vitest-environment jsdom */
/**
 * RESURFACE's picker when the chosen hour has passed while it was open: a press on a moment already past is no
 * answer — the picker stays open and proposes the next full hour — and the press after that books it.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dayAtIn, readerZone } from "@ohmail/app-logic/reader";
import { ResurfaceMenu } from "../../src/reader/actions/ResurfaceMenu.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import readerEn from "../../messages/reader.en.json" with { type: "json" };
import sharedEn from "../../messages/shared.en.json" with { type: "json" };

const EN: Messages = { ...readerEn, ...sharedEn };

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

function openPicker() {
  const act = vi.fn();
  const onClose = vi.fn();
  const store = vi.fn(async () => undefined);
  render(
    <TextProvider locale="en" messages={EN} timeZone={readerZone()}>
      <ResurfaceMenu
        phone={false}
        open
        onClose={onClose}
        anchor={{ current: document.body }}
        act={act}
        store={store}
      />
    </TextProvider>,
  );
  fireEvent.click(screen.getByRole("menuitem", { name: "Pick a date" }));
  return { act, onClose, store };
}

const today = () => document.querySelector<HTMLElement>(".oh-mini-day[data-today]")!;
const timeField = () => screen.getByLabelText("Time") as HTMLInputElement;

describe("the picker when the hour lapsed while it was open", () => {
  it("answers nothing on a press past the hour and proposes the next full hour", () => {
    const { act, onClose, store } = openPicker();
    vi.setSystemTime(new Date(2026, 10, 10, 9, 1));
    fireEvent.click(today());
    expect(act).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(store).not.toHaveBeenCalled();
    expect(timeField().value).toBe("10:00");
    expect(screen.getByRole("grid")).toBeTruthy();
  });

  it("books the proposed hour on the press that follows", async () => {
    const { act, onClose, store } = openPicker();
    vi.setSystemTime(new Date(2026, 10, 10, 9, 1));
    fireEvent.click(today());
    fireEvent.click(today());
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(act).toHaveBeenCalledTimes(1);
    expect(act).toHaveBeenCalledWith(dayAtIn("2026-11-10", "10:00", readerZone()).iso);
    expect(store).toHaveBeenCalledTimes(1);
    expect(store).toHaveBeenCalledWith("10:00");
    await expect(store.mock.results[0]?.value).resolves.toBeUndefined();
  });
});

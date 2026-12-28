/** @vitest-environment jsdom */
/**
 * The picker where the proposed next hour is swallowed by the spring clock switch: on the switch day the hour the
 * picker proposes must be one that exists — read back off the clock — and the press after that books it.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readerZone } from "@ohmail/app-logic/reader";
import { ResurfaceMenu } from "../../src/reader/actions/ResurfaceMenu.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import readerEn from "../../messages/reader.en.json" with { type: "json" };
import sharedEn from "../../messages/shared.en.json" with { type: "json" };

const EN: Messages = { ...readerEn, ...sharedEn };

vi.mock("@ohmail/app-logic/reader", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ohmail/app-logic/reader")>();
  return { ...actual, readerZone: () => "Europe/Zurich" };
});

beforeEach(() => {
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
  vi.useFakeTimers({ toFake: ["Date"] });
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

function openPicker() {
  const booked = vi.fn();
  const onClose = vi.fn();
  const store = vi.fn(async () => undefined);
  render(
    <TextProvider locale="en" messages={EN} timeZone={readerZone()}>
      <ResurfaceMenu
        phone={false}
        open
        onClose={onClose}
        anchor={{ current: document.body }}
        act={booked}
        stored="01:00"
        store={store}
      />
    </TextProvider>,
  );
  fireEvent.click(screen.getByRole("menuitem", { name: "Pick a date" }));
  return { booked, onClose, store };
}

const today = () => document.querySelector<HTMLElement>(".oh-mini-day[data-today]")!;
const timeField = () => screen.getByLabelText("Time") as HTMLInputElement;

describe("the picker where the proposed hour is swallowed by the spring switch", () => {
  it("proposes the hour the skipped one becomes and books it on the press after", () => {
    vi.setSystemTime(new Date("2026-03-28T23:59:00Z"));
    const { booked, onClose, store } = openPicker();
    vi.setSystemTime(new Date("2026-03-29T00:01:00Z"));
    fireEvent.click(today());
    expect(timeField().value).toBe("03:00");
    expect(screen.getByRole("grid")).toBeTruthy();
    expect(booked).not.toHaveBeenCalled();
    expect(store).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(today());
    expect(booked).toHaveBeenCalledTimes(1);
    expect(booked).toHaveBeenCalledWith("2026-03-29T01:00:00.000Z");
    expect(store).toHaveBeenCalledTimes(1);
    expect(store).toHaveBeenCalledWith("03:00");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("keeps the plain next-hour proposal on a day before the switch", () => {
    vi.setSystemTime(new Date("2026-03-27T23:59:00Z"));
    const { booked, onClose, store } = openPicker();
    vi.setSystemTime(new Date("2026-03-28T00:01:00Z"));
    fireEvent.click(today());
    expect(timeField().value).toBe("02:00");
    expect(screen.getByRole("grid")).toBeTruthy();
    expect(booked).not.toHaveBeenCalled();
    expect(store).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
});

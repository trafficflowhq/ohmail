/** @vitest-environment jsdom */
/**
 * The failed pane's recovery button names itself for the product the host actually has: on the phone that holds only
 * the calendar it says the calendar's landmark and goes to where the calendar lives; on a host with mail it stays the
 * way to Ohbox.
 */
import type { ReactNode } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PlaceBoundary } from "../../src/frame/place-boundary.js";
import { TextProvider } from "../../src/text/index.js";
import type { Messages } from "../../src/text/fill.js";
import frameEn from "../../messages/frame.en.json" with { type: "json" };
import calEn from "../../messages/calendar.en.json" with { type: "json" };

const state = vi.hoisted(() => ({
  products: "calendar" as "calendar" | "both",
  device: "phone" as "phone" | "desktop",
  go: vi.fn(),
}));

vi.mock("@ohmail/app-logic/session/report-events", () => ({ reportError: vi.fn() }));
vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({
    host: { device: { build: {} }, capabilities: { products: state.products } },
    plan: { device: state.device },
    commands: { go: state.go },
  }),
}));

let broken = true;
function Child(): ReactNode {
  if (broken) throw new Error("month pane threw");
  return <p>month drawn</p>;
}

function mount(words: Messages) {
  render(
    <TextProvider locale="en" messages={words} timeZone="UTC">
      <PlaceBoundary at="month" place="month">
        <Child />
      </PlaceBoundary>
    </TextProvider>,
  );
}

let errors: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  broken = true;
  state.products = "calendar";
  state.device = "phone";
  state.go.mockClear();
  errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  cleanup();
  errors.mockRestore();
});

describe("the failed pane's recovery button on the calendar-only phone", () => {
  it("names the calendar and asks for the calendar's own home, on the phone and on the desktop", () => {
    const words = { viewError: frameEn.viewError, calendar: calEn.calendar };
    mount(words);
    const buttons = screen.getAllByRole("button");
    expect(buttons.length, "retry, copy details and the recovery button").toBe(3);
    expect(buttons[2]!.textContent, "the recovery button is named by the calendar's landmark").toBe(
      "Calendar",
    );
    broken = false;
    fireEvent.click(buttons[2]!);
    expect(state.go).toHaveBeenCalledWith({ place: "agenda" });

    cleanup();
    state.device = "desktop";
    broken = true;
    mount(words);
    const wide = screen.getAllByRole("button");
    broken = false;
    fireEvent.click(wide[2]!);
    expect(state.go).toHaveBeenCalledWith({ place: "week" });
  });

  it("a host that also has mail keeps the way to Ohbox", () => {
    state.products = "both";
    mount({ viewError: frameEn.viewError, ohbox: { title: "Ohbox" } });
    const buttons = screen.getAllByRole("button");
    expect(buttons[2]!.textContent, "the last button still says Ohbox").toBe("Ohbox");
    broken = false;
    fireEvent.click(buttons[2]!);
    expect(state.go).toHaveBeenCalledWith({ place: "ohbox" });
  });
});

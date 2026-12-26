/**
 * WHAT THE TEST ASKS: in the proposal question, Shift with Alt, Control or Meta must stay untouched
 * (no adjust, no prevented default, the event still bubbles), while Shift with an arrow alone moves
 * the proposal and swallows the key.
 */
/** @vitest-environment jsdom */
import { cleanup, fireEvent, render } from "@testing-library/react";
import { type ComponentProps } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { ProposalQuestion } from "../../src/calendar/use-event-proposals.js";

vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({ plan: { device: "desktop" } }),
  useReport: () => () => {},
}));
vi.mock("../../src/text/index.js", () => ({
  useText: () => (key: string) => key,
  useLocale: () => "en",
  useTimeZone: () => "UTC",
}));
vi.mock("../../src/calendar/event-words.js", () => ({ calendarInterval: () => "some day" }));
vi.mock("@ohmail/ui/mail", () => ({ ActionPanel: () => null }));
vi.mock("../../src/calendar/own-addresses.js", () => ({}));
vi.mock("../../src/calendar/editable-event.js", () => ({}));
vi.mock("../../src/calendar/event-time-change.js", () => ({}));
vi.mock("../../src/frame/route.js", () => ({}));

function fixture(adjust: () => void): ComponentProps<typeof ProposalQuestion> {
  return {
    proposal: { draft: { start: { kind: "instant" }, title: "gather", tone: null }, adjust },
    today: "2026-11-10",
    zones: {},
  } as unknown as ComponentProps<typeof ProposalQuestion>;
}

afterEach(cleanup);

it("shift plus alt, control or meta leaves the key alone", () => {
  const adjust = vi.fn();
  const bubbled = vi.fn();
  const { getByTestId } = render(
    <div onKeyDown={bubbled} data-testid="wrap">
      <ProposalQuestion {...fixture(adjust)} />
    </div>,
  );
  const panel = getByTestId("wrap").querySelector("[data-proposal]") as HTMLElement;
  for (const chord of [{ altKey: true }, { ctrlKey: true }, { metaKey: true }]) {
    /* fireEvent answers false only when some handler prevented the default. */
    expect(fireEvent.keyDown(panel, { key: "ArrowRight", shiftKey: true, ...chord })).toBe(true);
  }
  expect(adjust).not.toHaveBeenCalled();
  expect(bubbled).toHaveBeenCalledTimes(3);
});

it("shift with the arrow alone moves the proposal and keeps the key", () => {
  const adjust = vi.fn();
  const bubbled = vi.fn();
  const { getByTestId } = render(
    <div onKeyDown={bubbled} data-testid="wrap">
      <ProposalQuestion {...fixture(adjust)} />
    </div>,
  );
  const panel = getByTestId("wrap").querySelector("[data-proposal]") as HTMLElement;
  const event = fireEvent.keyDown(panel, { key: "ArrowRight", shiftKey: true });
  expect(event).toBe(false);
  expect(adjust).toHaveBeenCalledTimes(1);
  expect(adjust).toHaveBeenCalledWith({ kind: "time", days: 1, minutes: 0 });
  expect(bubbled).not.toHaveBeenCalled();
});

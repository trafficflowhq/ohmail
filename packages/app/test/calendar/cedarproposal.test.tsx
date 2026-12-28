/**
 * WHAT THE TEST ASKS: a held press acts once per keydown of its first press, not on auto-repeat:
 * Shift+ArrowRight moves the proposal only on the first press and repeats leave the key untouched,
 * and Escape during a composing keystroke does not dismiss the keep-time panel.
 */
/** @vitest-environment jsdom */
import { cleanup, fireEvent, render } from "@testing-library/react";
import { createElement, type ComponentProps } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { ProposalQuestion } from "../../src/calendar/use-event-proposals.js";
import { proposalDetails } from "../../src/calendar/proposal-card.js";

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
vi.mock("@ohmail/ui/mail", () => ({ ActionPanel: () => createElement("button", null, "panel") }));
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

it("a held shift arrow moves the proposal once, repeats leave the key alone", () => {
  const adjust = vi.fn();
  const bubbled = vi.fn();
  const { getByTestId } = render(
    <div onKeyDown={bubbled} data-testid="wrap">
      <ProposalQuestion {...fixture(adjust)} />
    </div>,
  );
  const panel = getByTestId("wrap").querySelector("[data-proposal]") as HTMLElement;
  expect(fireEvent.keyDown(panel, { key: "ArrowRight", shiftKey: true })).toBe(false);
  for (let press = 0; press < 2; press += 1) {
    expect(fireEvent.keyDown(panel, { key: "ArrowRight", shiftKey: true, repeat: true })).toBe(true);
  }
  expect(adjust).toHaveBeenCalledTimes(1);
  expect(adjust).toHaveBeenCalledWith({ kind: "time", days: 1, minutes: 0 });
  expect(bubbled).toHaveBeenCalledTimes(2);
});

it("escape while composing leaves the keep-time panel open", () => {
  const keep = vi.fn();
  const t = ((key: string) => key) as unknown as Parameters<typeof proposalDetails>[5];
  const actions = {
    start: () => {},
    proposal: {
      card: () => ({
        outgoing: null,
        incoming: {
          id: "one",
          from: { name: "Pine North", address: "north@example.test" },
          invitation: { proposal: { start: { kind: "instant" }, end: { value: "" } } },
        },
      }),
      shortWhen: () => "14:00",
      when: () => "",
      baseOf: () => null,
      open: () => {},
      canKeep: true,
      currentTime: () => "13:00",
      keep,
    },
  } as unknown as Parameters<typeof proposalDetails>[0];
  const event = { id: "one" } as unknown as Parameters<typeof proposalDetails>[1];
  const { answers } = proposalDetails(actions, event, [], "2026-12-26", true, t);
  const { getByRole, queryByRole } = render(<div data-testid="wrap">{answers}</div>);
  fireEvent.click(getByRole("button", { name: "proposal.keep" }));
  const panel = getByRole("button", { name: "panel" }) as HTMLElement;
  fireEvent.keyDown(panel, { key: "Escape", isComposing: true });
  expect(queryByRole("button", { name: "panel" })).not.toBeNull();
  expect(queryByRole("button", { name: "proposal.keep" })).toBeNull();
  fireEvent.keyDown(panel, { key: "Escape" });
  expect(queryByRole("button", { name: "panel" })).toBeNull();
  expect(queryByRole("button", { name: "proposal.keep" })).not.toBeNull();
});

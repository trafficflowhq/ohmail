/** @vitest-environment jsdom */
/**
 * An outward arrow on the first or last desktop invitation row goes nowhere: mail stays put and focus stays on the row.
 */
import type { ComponentProps } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { InvitationsPanel } from "../../src/invitations/InvitationsPanel.js";

const { go, visit } = vi.hoisted(() => ({ go: vi.fn(), visit: vi.fn() }));

vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({ host: { wires: { calendar: {} } }, commands: { go } }),
  useReport: () => () => undefined,
  useSelectionBar: () => undefined,
}));
vi.mock("../../src/calendar/use-event-letters.js", () => ({
  useLetterWay: () => (id: string) => () => visit(id),
}));
vi.mock("../../src/text/index.js", () => ({ useText: () => (word: string) => word }));
vi.mock("../../src/frame/product.js", () => ({ eventRefString: (ref: { event: string }) => ref.event }));
vi.mock("../../src/calendar/patterns.js", () => ({ CalendarList: () => null }));
vi.mock("../../src/invitations/PhoneInvitation.js", () => ({ PhoneInvitation: () => null }));
type ItemStubProps = { row: { ref: { event: string } }; open: boolean; onOpen: () => void };
vi.mock("../../src/invitations/InvitationItem.js", async () => {
  const { AgendaRow } = await import("@ohmail/ui/calendar");
  return {
    InvitationItem: ({ row, open, onOpen }: ItemStubProps) => (
      <AgendaRow mark={{ kind: "outlined" }} title={row.ref.event} time="" open={open} onOpen={onOpen} />
    ),
  };
});
vi.mock("../../src/invitations/use-invitations.js", () => {
  const rows = [
    { recordId: "a", ref: { event: "first", day: "2026-12-25", occurrence: null }, letter: "a" },
    { recordId: "b", ref: { event: "second", day: "2026-12-25", occurrence: null } },
    { recordId: "c", ref: { event: "third", day: "2026-12-25", occurrence: null }, letter: "c" },
  ];
  return {
    GROUPS: ["toAnswer", "changed", "unsupported", "answered"],
    useInvitations: () => ({
      groups: { waiting: 3, toAnswer: rows, changed: [], unsupported: [], answered: [] },
      today: "2026-12-25",
      sources: { calendars: [], tones: new Map() },
    }),
  };
});

const plan = {
  size: "compact",
  short: false,
  pointer: "fine",
  device: "desktop",
  pose: null,
  rail: "dock",
  columns: 1,
  handles: false,
};

function withOpen(open: string | null) {
  return {
    route: { place: "week", sub: null, open, stage: null, words: {} },
    plan,
    keysHere: true,
    onClose: vi.fn(),
  } as unknown as ComponentProps<typeof InvitationsPanel>;
}

const rowOf = (name: string) => screen.getByRole("button", { name });

afterEach(cleanup);
beforeEach(() => {
  go.mockClear();
  visit.mockClear();
});

type StepCase = { focus: string; key: string; lands?: string };
it.each<StepCase>([
  { focus: "first", key: "ArrowUp" },
  { focus: "third", key: "ArrowDown" },
  { focus: "second", key: "ArrowDown", lands: "third" },
])("from the $focus row, $key", ({ focus, key, lands }) => {
  render(<InvitationsPanel {...withOpen(null)} />);
  const row = rowOf(focus);
  row.focus();
  expect(fireEvent.keyDown(row, { key })).toBe(false);
  expect(document.activeElement).toBe(row);
  if (lands) {
    expect(visit).toHaveBeenCalledTimes(1);
    expect(visit).toHaveBeenCalledWith("c");
    expect(go).not.toHaveBeenCalled();
  } else {
    expect(visit).not.toHaveBeenCalled();
    expect(go).not.toHaveBeenCalled();
  }
});

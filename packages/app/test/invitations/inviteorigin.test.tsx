/** @vitest-environment jsdom */
/**
 * A step from the invitation list leaves from the row the keyboard stands on, not from the open one:
 * with nothing open, walking down from the second row reaches the third, not the first.
 */
import type { ComponentProps } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InvitationsPanel } from "../../src/invitations/InvitationsPanel.js";

const { go } = vi.hoisted(() => ({ go: vi.fn() }));

vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({ host: { wires: { calendar: {} } }, commands: { go } }),
  useReport: () => () => undefined,
  useSelectionBar: () => undefined,
}));
vi.mock("../../src/calendar/use-event-letters.js", () => ({ useLetterWay: () => () => undefined }));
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
    { recordId: "a", ref: { event: "first", day: "2026-12-25", occurrence: null } },
    { recordId: "b", ref: { event: "second", day: "2026-12-25", occurrence: null } },
    { recordId: "c", ref: { event: "third", day: "2026-12-25", occurrence: null } },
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
beforeEach(() => go.mockClear());

describe("stepping from the row the keyboard stands on", () => {
  it.each([
    { open: null as string | null, focus: "second", key: "ArrowDown", lands: "third" },
    { open: "first", focus: "second", key: "j", lands: "third" },
    { open: "first", focus: "first", key: "ArrowDown", lands: "second" },
  ])("from the focused $focus row, $key opens $lands", ({ open, focus, key, lands }) => {
    render(<InvitationsPanel {...withOpen(open)} />);
    const row = rowOf(focus);
    row.focus();
    fireEvent.keyDown(row, { key });
    expect(go).toHaveBeenCalledTimes(1);
    expect(go).toHaveBeenCalledWith(expect.objectContaining({ open: lands }));
    expect(document.activeElement).toBe(rowOf(lands));
  });
});

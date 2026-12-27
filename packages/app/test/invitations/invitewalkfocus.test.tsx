/** @vitest-environment jsdom */
/**
 * Walking the invitations with j or the arrows takes the keyboard with it: on the desktop the focus
 * stands on the row that was just asked for, so a press after a walk opens the walked row.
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
  ];
  return {
    GROUPS: ["toAnswer", "changed", "unsupported", "answered"],
    useInvitations: () => ({
      groups: { waiting: 2, toAnswer: rows, changed: [], unsupported: [], answered: [] },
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

describe("walking the desktop panel with the keys", () => {
  it("j walks, the focus follows to the row asked for, and Enter opens the walked row", () => {
    const view = render(<InvitationsPanel {...withOpen("first")} />);
    const first = rowOf("first");
    first.focus();
    fireEvent.keyDown(first, { key: "j" });
    expect(go).toHaveBeenCalledTimes(1);
    expect(go).toHaveBeenCalledWith(expect.objectContaining({ open: "second" }));
    view.rerender(<InvitationsPanel {...withOpen("second")} />);
    expect(document.activeElement).toBe(rowOf("second"));
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Enter" });
    expect(go.mock.calls.map(([ask]) => ask.open)).toEqual(["second", "second"]);
    fireEvent.keyDown(rowOf("second"), { key: "ArrowUp" });
    expect(document.activeElement).toBe(rowOf("first"));
    expect(go).toHaveBeenLastCalledWith(expect.objectContaining({ open: "first" }));
  });

  it("Ctrl with an arrow walks nothing and asks for nothing", () => {
    render(<InvitationsPanel {...withOpen("first")} />);
    const first = rowOf("first");
    first.focus();
    fireEvent.keyDown(first, { key: "ArrowDown", ctrlKey: true });
    expect(document.activeElement).toBe(first);
    expect(go).not.toHaveBeenCalled();
  });
});

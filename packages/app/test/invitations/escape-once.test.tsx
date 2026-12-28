/** @vitest-environment jsdom */
/**
 * A held Escape acts once: its auto-repeats close nothing, and only a fresh Escape closes the sheet.
 * A held walking key still walks — the repeat rule is Escape's alone.
 */
import type { ComponentProps, KeyboardEventHandler } from "react";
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
vi.mock("../../src/frame/product.js", () => ({
  eventRefString: (ref: { event: string }) => ref.event,
}));
vi.mock("../../src/calendar/patterns.js", () => ({ CalendarList: () => null }));
vi.mock("../../src/invitations/InvitationItem.js", () => ({ InvitationItem: () => null }));
vi.mock("../../src/invitations/PhoneInvitation.js", () => ({
  PhoneInvitation: ({ onKeys }: { onKeys: KeyboardEventHandler<HTMLDivElement> }) => (
    <div data-testid="sheet" onKeyDown={onKeys} />
  ),
}));
vi.mock("../../src/invitations/use-invitations.js", () => ({
  GROUPS: ["toAnswer", "changed", "unsupported", "answered"],
  useInvitations: () => ({
    groups: {
      waiting: 0,
      toAnswer: [],
      changed: [],
      unsupported: [],
      answered: [{ recordId: "A", ref: { event: "A", day: "2026-12-25", occurrence: null } }],
    },
    today: "2026-12-25",
    sources: { calendars: [], tones: new Map() },
  }),
}));

const props = {
  route: { place: "week", sub: null, open: null, stage: null, words: {} },
  plan: {
    size: "compact",
    short: false,
    pointer: "coarse",
    device: "phone",
    pose: null,
    rail: "dock",
    columns: 1,
    handles: false,
  },
  keysHere: true,
  onClose: vi.fn(),
} as unknown as ComponentProps<typeof InvitationsPanel>;

const sheet = () => screen.getByTestId("sheet");

afterEach(cleanup);
beforeEach(() => {
  go.mockClear();
  (props.onClose as ReturnType<typeof vi.fn>).mockClear();
});

describe("the phone sheet's keys under a held press", () => {
  it("a held Escape closes nothing; the fresh Escape that follows closes once", () => {
    render(<InvitationsPanel {...props} />);
    fireEvent.keyDown(sheet(), { key: "Escape", repeat: true });
    expect(go).not.toHaveBeenCalled();
    expect(props.onClose).not.toHaveBeenCalled();
    /* false here: the fresh Escape was acted on and its default prevented. */
    expect(fireEvent.keyDown(sheet(), { key: "Escape" })).toBe(false);
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  it("a repeated ArrowDown on the initial sheet still walks once and closes nothing", () => {
    render(<InvitationsPanel {...props} />);
    fireEvent.keyDown(sheet(), { key: "ArrowDown", repeat: true });
    expect(go).toHaveBeenCalledTimes(1);
    expect(props.onClose).not.toHaveBeenCalled();
  });
});

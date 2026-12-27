/** @vitest-environment jsdom */
/**
 * While an IME is converting a key the phone sheet stays put: a composing ArrowDown walks no rows and a
 * converting Escape (keyCode 229) closes nothing, and a plain j still walks and still returns false.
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

describe("the phone sheet's keys under an IME candidate", () => {
  it("a composing ArrowDown and a converting Escape move nothing and close nothing", () => {
    render(<InvitationsPanel {...props} />);
    expect(fireEvent.keyDown(sheet(), { key: "ArrowDown", isComposing: true })).toBe(true);
    expect(fireEvent.keyDown(sheet(), { key: "Escape", keyCode: 229 })).toBe(true);
    expect(go).not.toHaveBeenCalled();
    expect(props.onClose).not.toHaveBeenCalled();
  });

  it("a plain j still walks, returning false from the dispatch", () => {
    render(<InvitationsPanel {...props} />);
    expect(fireEvent.keyDown(sheet(), { key: "j" })).toBe(false);
    expect(go).toHaveBeenCalledTimes(1);
    cleanup();
  });
});

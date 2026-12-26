/** @vitest-environment jsdom */
/**
 * When an answer finishes after the panel has departed (back pressed while the answer was out), the
 * gone panel opens no next invitation and closes no event; while it is still there, the next waiting one opens.
 */
import type { ComponentProps } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InvitationsPanel } from "../../src/invitations/InvitationsPanel.js";

const { go, event, pressAnswer } = vi.hoisted(() => ({ go: vi.fn(), event: vi.fn(), pressAnswer: vi.fn() }));

vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({ host: { wires: { calendar: {} } }, commands: { go, event } }),
  useReport: () => () => undefined,
  useSelectionBar: () => undefined,
}));
vi.mock("@ohmail/app-logic/calendar/invitations", () => ({ pressAnswer }));
vi.mock("../../src/calendar/use-event-letters.js", () => ({ useLetterWay: () => () => undefined }));
vi.mock("../../src/text/index.js", () => ({ useText: () => (word: string) => word }));
vi.mock("../../src/frame/product.js", () => ({ eventRefString: (ref: { event: string }) => ref.event }));
vi.mock("../../src/calendar/patterns.js", () => ({ CalendarList: () => null }));
vi.mock("../../src/invitations/InvitationItem.js", () => ({ InvitationItem: () => null }));
vi.mock("../../src/invitations/PhoneInvitation.js", () => ({
  PhoneInvitation: ({ answer }: { answer: (value: string) => void }) => (
    <button onClick={() => answer("accepted")}>answer</button>
  ),
}));
vi.mock("../../src/invitations/use-invitations.js", () => ({
  GROUPS: ["toAnswer", "changed", "unsupported", "answered"],
  useInvitations: () => ({
    groups: {
      waiting: 2,
      toAnswer: [
        { recordId: "ra", ref: { event: "A", day: "2026-12-25", occurrence: null } },
        { recordId: "rb", ref: { event: "B", day: "2026-12-25", occurrence: null } },
      ],
      changed: [],
      unsupported: [],
      answered: [],
    },
    today: "2026-12-25",
    sources: { calendars: [], tones: new Map() },
  }),
}));

const props = {
  route: { place: "week", sub: null, open: "A", stage: null, words: {} },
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
  onClose: vi.fn(),
} as unknown as ComponentProps<typeof InvitationsPanel>;

const button = () => screen.getByRole("button", { name: "answer" });
const taken = (resolve: (value: object) => void) =>
  resolve({ pressed: true, verdict: { kind: "taken" }, say: null });

afterEach(cleanup);
beforeEach(() => {
  go.mockClear();
  event.mockClear();
  pressAnswer.mockClear();
});

describe("an answer finishing after the panel has departed", () => {
  it("leaves the place alone when the answer is taken after unmount", async () => {
    let resolve!: (value: object) => void;
    pressAnswer.mockImplementation(() => new Promise((r) => (resolve = r)));
    render(<InvitationsPanel {...props} />);
    fireEvent.click(button());
    expect(pressAnswer).toHaveBeenCalledTimes(1);
    cleanup();
    await act(async () => {
      taken(resolve);
    });
    expect(go).not.toHaveBeenCalled();
    expect(event).not.toHaveBeenCalled();
  });

  it("opens the next waiting invitation once while the panel is still there", async () => {
    let resolve!: (value: object) => void;
    pressAnswer.mockImplementation(() => new Promise((r) => (resolve = r)));
    render(<InvitationsPanel {...props} />);
    fireEvent.click(button());
    expect(pressAnswer).toHaveBeenCalledTimes(1);
    await act(async () => {
      taken(resolve);
    });
    expect(go).toHaveBeenCalledTimes(1);
    expect(go.mock.calls[0][0]).toMatchObject({ open: "B" });
  });
});

/** @vitest-environment jsdom */
// The report of a finished answer is in the language on screen when it lands, not at the press.
import type { ComponentProps } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { InvitationsPanel } from "../../src/invitations/InvitationsPanel.js";

const { report, pressAnswer, go, event, lang } = vi.hoisted(() => {
  return { report: vi.fn(), pressAnswer: vi.fn(), go: vi.fn(), event: vi.fn(), lang: { on: "en" } };
});

vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({ host: { wires: { calendar: {} } }, commands: { go, event } }),
  useReport: () => report,
  useSelectionBar: () => undefined,
}));
vi.mock("@ohmail/app-logic/calendar/invitations", () => ({ pressAnswer }));
vi.mock("../../src/calendar/use-event-letters.js", () => ({ useLetterWay: () => () => undefined }));
vi.mock("../../src/text/index.js", () => ({
  useText: (ns: string) => {
    const seen = lang.on;
    return (key: string) => `${seen} ${ns} ${key}`;
  },
}));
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
      waiting: 1,
      toAnswer: [{ recordId: "ra", ref: { event: "A", day: "2026-12-25", occurrence: null } }],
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

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  lang.on = "en";
});

describe("the answer report follows the language on screen", () => {
  it("reports a taken answer in the language after the switch", async () => {
    let resolve!: (value: object) => void;
    pressAnswer.mockImplementation(() => new Promise((r) => (resolve = r)));
    const view = render(<InvitationsPanel {...props} />);
    fireEvent.click(button());
    lang.on = "de";
    view.rerender(<InvitationsPanel {...props} />);
    await act(async () => {
      resolve({ pressed: true, verdict: { kind: "taken" }, say: null });
    });
    expect(report).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledWith("de invitations answer.accepted");
  });

  it("reports a gone press in the language of the mount", async () => {
    let resolve!: (value: object) => void;
    pressAnswer.mockImplementation(() => new Promise((r) => (resolve = r)));
    render(<InvitationsPanel {...props} />);
    fireEvent.click(button());
    await act(async () => {
      resolve({ pressed: false, say: "refusal.gone" });
    });
    expect(report).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledWith("en event refusal.gone");
  });
});

import { describe, expect, it, vi } from "vitest";
import type { CalendarEventRecord } from "@ohmail/app-logic/calendar";
import type { EngineMessage } from "@ohmail/wire";
import { LinkedInvitation } from "../../src/reader/LinkedInvitation.js";

// The organizer name is the only thing that moves between the cases; everything else stands still.
const fx = vi.hoisted(() => ({ name: "  " }));

vi.mock("../../src/frame/commands", () => ({
  useFrame: () => ({ host: { wires: { calendar: {} } } }),
}));
vi.mock("@ohmail/app-logic/mail-state", () => ({
  useMailboxFacts: () => [{ id: "m", address: "me@example.test", addressIsOwn: true }],
}));
vi.mock("@ohmail/app-logic/screener", () => ({ senderCheckFact: () => undefined }));
vi.mock("../../src/reader/InvitationLetterCard", () => ({ InvitationLetterCard: () => null }));
vi.mock("../../src/calendar/where", () => ({
  useSources: () => ({
    calendars: [{ id: "c", connectionId: "k", shown: true, access: "owner" }],
    connections: new Map([["k", { provider: "microsoft", status: "active", grantMailboxId: null }]]),
    events: [{ record: { ...recordBase, organizer: { address: "host@example.test", name: fx.name } } }],
  }),
}));

const at = (day: string, time: string) => `${day}T${time}`;

const recordBase: CalendarEventRecord = {
  id: "ev-one",
  calendarId: "c",
  uid: "uid-one",
  recurrenceId: "",
  thisAndFuture: false,
  sequence: 1,
  status: "confirmed",
  title: "Team sync",
  notes: null,
  place: null,
  callLink: null,
  start: { kind: "floating", value: at("20261116", "090000") },
  end: null,
  duration: null,
  startsAt: at("2026-11-16", "09:00:00Z"),
  endsAt: null,
  occurrenceAt: null,
  repeat: null,
  busy: true,
  private: false,
  organizer: null,
  myAnswer: "none",
  heldBack: false,
  invitees: [{ address: "me@example.test", name: null, role: "required", answer: "none" }],
  alarms: [],
  cut: false,
  writes: [],
  updatedAt: at("2026-11-16", "08:00:00Z"),
};

type ShownProps = {
  from: string;
  invitation: { organizer: string };
};

function shown(name: string): ShownProps {
  fx.name = name;
  const element = LinkedInvitation({
    message: { mailboxId: "m" } as unknown as EngineMessage,
    match: (rows) => rows[0] ?? null,
    fallback: null,
    compactTarget: null,
    reply: () => Promise.resolve(undefined as never),
  });
  return (element as unknown as { props: ShownProps }).props;
}

describe("the linked invitation on a letter with a blank organizer name", () => {
  it("names the host by address when the name is only spaces", () => {
    const props = shown("  ");
    expect(props.from).toBe("host@example.test");
    expect(props.invitation.organizer).toBe("host@example.test");
  });

  it("shows a real name exactly as it is, spaces and all", () => {
    const props = shown(" Team ");
    expect(props.from).toBe(" Team ");
    expect(props.invitation.organizer).toBe("host@example.test");
  });
});

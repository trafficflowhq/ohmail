/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { ReaderInvitation } from "../app/components/ReaderInvitation";

const seen = vi.hoisted(() => ({
  events: [] as unknown[],
  from: [] as (string | null)[],
  organizers: [] as (string | null)[],
}));

vi.mock("@ohmail/app-logic/reader/doors", () => ({
  useDoors: () => ({ files: { eventsOf: () => seen.events } }),
}));
vi.mock("@ohmail/app-logic/engine", () => ({ useDemoMode: () => false }));
vi.mock("@ohmail/app/frame", () => ({ useFrame: () => ({ host: {} }) }));
vi.mock("../app/api-client", () => ({ api: vi.fn() }));
vi.mock("../app/components/IcsEventCard", () => ({
  IcsEventCards: () => null,
  formatWhen: vi.fn(() => "some day"),
}));
vi.mock("../app/components/InvitationNote", () => ({ InvitationNote: () => null }));
vi.mock("@ohmail/app/reader", () => ({
  LinkedInvitation: () => null,
  InvitationLetterCard: (props: {
    from: string | null;
    invitation: { organizer: string | null };
  }) => {
    seen.from.push(props.from);
    seen.organizers.push(props.invitation.organizer);
    return <div data-testid="card-from">{props.from}</div>;
  },
}));

const host = "xn--bcher-kva.example";

function letter(from: { name: string | null; address: string }, organizer: string | null): EngineMessage {
  return {
    id: "p",
    subject: "Gathering",
    from,
    invitation: {
      method: "REQUEST", uid: "uid-one", recurrenceId: "", sequence: 0,
      start: null, startsAt: null, organizer, invitedAddress: null, answer: null, answeredAt: null,
    },
  } as unknown as EngineMessage;
}

const matchingEvent = {
  uid: "uid-one", method: "REQUEST", sequence: 0, recurrenceId: "", cancelled: false,
  organizer: { email: `team@${host}` },
  start: { allDay: true, wall: { year: 2026, month: 12, day: 29 }, epochMs: null },
  end: null,
};

function draw(message: EngineMessage, event: unknown = null) {
  if (event) seen.events.push({ event });
  return render(
    <ReaderInvitation messageId="p" message={message} invitationWithoutEvent={false} text="" full />,
  );
}

afterEach(() => {
  cleanup();
  seen.events.length = 0;
  seen.from.length = 0;
  seen.organizers.length = 0;
});

describe("the invitation card's from line", () => {
  const team = letter({ name: "Team", address: `team@${host}` }, `team@${host}`);
  it.each(["\u200B", `team@${host}`])("falls through an invisible sender name %j to the organizer address", (name) => {
    draw(letter({ name, address: `team@${host}` }, `team@${host}`));
    expect(screen.getByTestId("card-from").textContent).toBe("team@bücher.example");
    expect(seen.organizers).toEqual([`team@${host}`]);
  });

  it("keeps a matching sender's name over an invisible organizer name", () => {
    draw(team, { ...matchingEvent, organizer: { email: `team@${host}`, name: "\u200B" } });
    expect(screen.getByTestId("card-from").textContent).toBe("Team");
  });

  it("keeps a real organizer event name", () => {
    draw(team, { ...matchingEvent, organizer: { email: `team@${host}`, name: "Office" } });
    expect(screen.getByTestId("card-from").textContent).toBe("Office");
  });
});
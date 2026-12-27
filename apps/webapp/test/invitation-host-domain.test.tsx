/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { ReaderInvitation } from "../app/components/ReaderInvitation";

const seen = vi.hoisted(() => ({ organizers: [] as (string | null)[] }));

vi.mock("@ohmail/app-logic/reader/doors", () => ({ useDoors: () => ({}) }));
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
  InvitationLetterCard: ({ from, invitation }: { from: string | null; invitation: { organizer: string | null } }) => {
    seen.organizers.push(invitation.organizer);
    return <div data-testid="card-from">{from}</div>;
  },
}));

const host = "xn--bcher-kva.example";

function letter(from: { name: string | null; address: string }, organizer: string | null): EngineMessage {
  return {
    id: "p",
    subject: "Gathering",
    from,
    invitation: {
      method: "REQUEST",
      uid: "uid-one",
      recurrenceId: "",
      sequence: 0,
      start: null,
      startsAt: null,
      organizer,
      invitedAddress: null,
      answer: null,
      answeredAt: null,
    },
  } as unknown as EngineMessage;
}

function draw(message: EngineMessage) {
  return render(<ReaderInvitation messageId="p" message={message} invitationWithoutEvent={false} text="" full />);
}

afterEach(() => {
  cleanup();
  seen.organizers.length = 0;
});

describe("the invitation card's from line", () => {
  it("reads the organizer's domain when the letter has no sender name", () => {
    draw(letter({ name: null, address: `team@${host}` }, `team@${host}`));
    expect(screen.getByTestId("card-from").textContent).toContain("team@bücher.example");
    expect(seen.organizers).toEqual([`team@${host}`]);
  });

  it("keeps the readable organizer when the sender is another person", () => {
    draw(letter({ name: "Relay", address: "relay@elsewhere.example" }, `team@${host}`));
    expect(screen.getByTestId("card-from").textContent).toBe("team@bücher.example");
  });

  it("still shows a matching sender's own name", () => {
    draw(letter({ name: "Team", address: `team@${host}` }, `team@${host}`));
    expect(screen.getByTestId("card-from").textContent).toBe("Team");
  });
});
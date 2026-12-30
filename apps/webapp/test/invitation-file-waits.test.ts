/**
 * The file a meeting card stands for. While the letter's one calendar file is still being read it is left out of the
 * letter's list, so that it does not stand for a moment and go when the card takes it.
 */
import { describe, expect, it } from "vitest";
import { invitationFileOf } from "../app/components/ReaderInvitation";

type Message = Parameters<typeof invitationFileOf>[0];
type Files = Parameters<typeof invitationFileOf>[1];

const invitation = {
  method: "REQUEST", uid: "meeting-one", recurrenceId: "", sequence: 0, start: null, startsAt: null,
  organizer: "host@host.example", invitedAddress: null, answer: null, answeredAt: null,
};
const letter = (over: object = {}) => ({ id: "letter-one", folder: "INBOX", invitation, ...over }) as unknown as Message;
const file = (id: string, mimeType: string, state = "loading") => ({ id, filename: id, mimeType, sizeBytes: 1_024, state, inline: false });
const calendar = file("invite.ics", "text/calendar; method=REQUEST");
const picture = file("photo.png", "image/png");
const event = {
  partId: "invite.ics",
  event: { uid: "meeting-one", method: "REQUEST", cancelled: false, recurrenceId: null, sequence: 0, organizer: { email: "host@host.example" } },
};
const files = (items: readonly object[], reading: boolean, events: readonly object[] = []) => ({
  itemsOf: () => ({ state: "ready", items }), eventsPending: () => reading, eventsOf: () => events,
}) as unknown as Files;

describe("the file a meeting card stands for", () => {
  it("is left out while it is being fetched, and once the card has taken it", () => {
    expect(invitationFileOf(letter(), files([picture, calendar], true))).toBe("invite.ics");
    expect(invitationFileOf(letter(), files([picture, calendar], false, [event]))).toBe("invite.ics");
  });

  it("stands when the read is over and the card did not take it", () => {
    const another = { ...event, event: { ...event.event, uid: "meeting-two" } };
    expect(invitationFileOf(letter(), files([calendar], false, [another]))).toBeUndefined();
    expect(invitationFileOf(letter(), files([calendar], false))).toBeUndefined();
  });

  it("stands in a letter that has no card, however long nobody reads it", () => {
    expect(invitationFileOf(letter({ invitation: undefined }), files([calendar], true))).toBeUndefined();
    expect(invitationFileOf(letter({ invitation: { ...invitation, method: "REPLY" } }), files([calendar], true))).toBeUndefined();
  });

  it("stands where nobody fetches it, and where its fetch is over", () => {
    for (const state of ["idle", "ready", "failed", "too_large"])
      expect(invitationFileOf(letter(), files([file("invite.ics", "text/calendar", state)], true))).toBeUndefined();
    for (const folder of ["Trash", "ohmail/Quarantine", "Junk"])
      expect(invitationFileOf(letter({ folder }), files([calendar], true))).toBeUndefined();
  });

  it("stands with its fellows where the letter has several", () => {
    expect(invitationFileOf(letter(), files([calendar, file("second.ics", "application/ics")], true))).toBeUndefined();
  });
});

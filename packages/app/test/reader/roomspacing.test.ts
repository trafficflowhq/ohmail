import { describe, expect, it } from "vitest";
import type { CalendarEventRecord } from "@ohmail/wire";
import { invitationChanged } from "../../src/reader/invitation-change.js";
import type { InvitationLetterProps } from "../../src/reader/InvitationLetterCard.js";

/**
 * A newer request that keeps the same start and room is not a change when the room
 * name only differs in its spacing: one gap, a non-breaking gap or two spaces.
 */

function ask(recordPlace: string, letterPlace: string) {
  const props = {
    invitation: { method: "REQUEST", answer: null, sequence: 2, recurrenceId: "" },
    start: { kind: "floating", value: "20261228T100000" },
    end: null,
    repeat: null,
    copyable: true,
    place: letterPlace,
  } as unknown as InvitationLetterProps;
  const record = {
    sequence: 1,
    recurrenceId: "",
    start: { kind: "floating", value: "20261228T100000" },
    end: null,
    repeat: null,
    place: recordPlace,
  } as unknown as CalendarEventRecord;
  return invitationChanged(props, record);
}

const roomTwelveWithNonBreakingGap = `Room${String.fromCharCode(0xa0)}12`;

describe("the same room written with other spacing", () => {
  it("holds when one gap arrives as a non-breaking space", () => {
    expect(ask("Room 12", roomTwelveWithNonBreakingGap)).toBe(false);
  });

  it("holds when one gap arrives as two spaces", () => {
    expect(ask("Room 12", "Room  12")).toBe(false);
  });

  it("still changes when a different room comes with the newer request", () => {
    expect(ask("Room 12", "Room 13")).toBe(true);
  });
});

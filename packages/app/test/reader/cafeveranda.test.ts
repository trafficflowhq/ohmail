import { describe, expect, it } from "vitest";
import type { CalendarEventRecord } from "@ohmail/wire";
import { invitationChanged } from "../../src/reader/invitation-change.js";
import type { InvitationLetterProps } from "../../src/reader/InvitationLetterCard.js";

/**
 * A newer request that keeps the same start and venue is not a change, even when the
 * spelling of the venue differs only in accents (precomposed vs combining).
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

describe("a place that changed only in its encoding", () => {
  it("holds when the accent is precomposed in one copy and combining in the other", () => {
    expect(ask("Café Nord", `Cafe\u0301 Nord`)).toBe(false);
  });

  it("still changes when a different place comes with the newer request", () => {
    expect(ask("Café Nord", "Café Süd")).toBe(true);
  });
});

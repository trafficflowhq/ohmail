import { describe, expect, it } from "vitest";
import type { CalendarEventRecord } from "@ohmail/wire";
import { sameTime, unansweredChange } from "../../src/reader/invitation-change.js";
import type { InvitationLetterProps } from "../../src/reader/InvitationLetterCard.js";

/**
 * A weekly Zurich invitation written with or without seconds is the same wall clock in the same zone:
 * one series, not a change. A clock that differs by a second is a change.
 */

function ask(proposedWall: string, savedWall: string) {
  const props = {
    invitation: { method: "REQUEST", answer: null, sequence: 1, recurrenceId: "" },
    start: { kind: "zoned", value: proposedWall, zone: "Europe/Zurich" },
    end: null,
    repeat: "FREQ=WEEKLY",
    copyable: true,
  } as unknown as InvitationLetterProps;
  const copy = {
    sequence: 1,
    recurrenceId: "",
    start: { kind: "zoned", value: savedWall, zone: "Europe/Zurich" },
    end: null,
    repeat: { rules: ["FREQ=WEEKLY"] },
  } as unknown as CalendarEventRecord;
  return unansweredChange(props, copy);
}

describe("the weekly wall clock spelled with or without seconds", () => {
  it("holds when the same Zurich clock drops its seconds", () => {
    expect(
      sameTime(
        { kind: "zoned", value: "20261227T1030", zone: "Europe/Zurich" },
        { kind: "zoned", value: "20261227T103000", zone: "Europe/Zurich" },
      ),
    ).toBe(true);
    expect(ask("20261227T1030", "20261227T103000")).toBe(false);
  });

  it("still changes when the second differs", () => {
    expect(ask("20261227T103001", "20261227T103000")).toBe(true);
  });
});

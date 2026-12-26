import { describe, expect, it } from "vitest";
import { intlZones } from "@ohmail/cal-core";
import type { EngineMessage } from "@ohmail/wire";
import { laterWordsOf } from "../../../src/calendar/invitations/index.js";
import { event, OWN } from "./fixtures.js";

const KEEPER = ["keeper", "studio.test"].join("@");

/** A cancellation letter of the second revision, stamped or unstamped. */
const cancel = (id: string, stampedAt: string | null): EngineMessage =>
  ({
    id,
    mailboxId: "box",
    folder: "INBOX",
    from: { address: KEEPER, name: null },
    invitation: {
      method: "CANCEL",
      calendarEventId: "copy",
      uid: "party",
      recurrenceId: "",
      sequence: 2,
      organizer: KEEPER,
      invitedAddress: OWN,
      answer: null,
      answeredAt: null,
      ...(stampedAt === null ? {} : { stampedAt }),
    },
  }) as EngineMessage;

describe("the latest cancellation letter of one revision", () => {
  const held = event("copy", "20261118", { sequence: 1 });
  const words = (letters: EngineMessage[]) => laterWordsOf(letters, intlZones())(held, null, "box");
  const older = cancel("old", "2026-11-17T09:00:00Z");
  const newer = cancel("new", "2026-11-17T11:00:00Z");

  it("Two trusted stamps order the cancellations however the letters arrive", () => {
    expect(words([older, newer])).toEqual({ letter: "new", cancelled: true, start: null });
    expect(words([newer, older])).toEqual({ letter: "new", cancelled: true, start: null });
  });

  it("Keeps the first letter where an older one carries no stamp", () => {
    const unstamped = cancel("old", null);
    expect(words([unstamped, newer])).toEqual({ letter: "old", cancelled: true, start: null });
  });
});

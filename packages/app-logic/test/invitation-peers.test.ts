/** The standing checks read each letter's uid only as often as the letters arrive, not once per pair. */
import { describe, expect, it } from "vitest";
import { intlZones } from "@ohmail/cal-core";
import type { MessageInvitationDTO } from "@ohmail/wire";
import { invitationStandingOf, letterInvitations } from "../src/calendar/invitations/index.js";
import { OWN, ZURICH } from "./calendar/invitations/fixtures.js";

const invited = (
  id: string,
  over: Partial<MessageInvitationDTO> = {},
  mailboxId = "box",
  folder = "INBOX",
) => ({
  id,
  mailboxId,
  subject: id,
  folder,
  from: { address: "mila@studio.test", name: "Mila" },
  invitation: {
    method: "REQUEST" as const,
    uid: "lunch",
    recurrenceId: "",
    sequence: 0,
    start: "20261118T110000Z",
    startsAt: "2026-11-18T11:00:00.000Z",
    organizer: "mila@studio.test",
    invitedAddress: OWN,
    answer: null,
    answeredAt: null,
    ...over,
  },
});

const listed = (letters: ReturnType<typeof invited>[]) =>
  letterInvitations({
    letters,
    events: [],
    ownAddresses: [OWN],
    todayKey: "2026-11-16",
    zone: ZURICH,
    zones: intlZones(),
  });

const SEED = 127;
let seedState = SEED;
let step = 0;

/** Seeded draws: the same sequence every run, and the step names the draw that went wrong. */
function draw(n: number): number {
  seedState = (Math.imul(seedState, 1664525) + 1013904223) >>> 0;
  step += 1;
  const value = Math.floor((seedState / 4294967296) * n);
  if (value >= n) throw new Error(`seed ${SEED} step ${step}: draw of ${n} out of range`);
  return value;
}

describe("mailed revisions within their own series", () => {
  it("counts uid reads in a bounded way over many requests", () => {
    let uidReads = 0;
    const total = 1000;
    const letters: ReturnType<typeof invited>[] = [];
    for (let index = 0; index < total; index++) {
      const uid = `series-${index}`;
      letters.push({
        id: `copy-${index}`,
        mailboxId: "box",
        subject: `copy-${index}`,
        folder: "INBOX",
        from: { address: "mila@studio.test", name: "Mila" },
        invitation: {
          method: "REQUEST" as const,
          get uid() {
            uidReads += 1;
            return uid;
          },
          recurrenceId: "",
          sequence: 0,
          start: "20261118T110000Z",
          startsAt: "2026-11-18T11:00:00.000Z",
          organizer: "mila@studio.test",
          invitedAddress: OWN,
          answer: null,
          answeredAt: null,
        },
      });
    }
    const rows = listed(letters);
    expect(rows).toHaveLength(total);
    expect(uidReads, `seed ${SEED} step ${step}: uid reads`).toBeLessThanOrEqual(12000);
  });

  it("keeps the drawn batch's rows exactly what the standing checks pick over every letter", () => {
    const uidNames = ["lunch", "dinner", "supper", "brunch"];
    const mailboxNames = ["box-one", "box-two"];
    const letters: ReturnType<typeof invited>[] = [];
    for (let index = 0; index < 30; index++) {
      const uid = uidNames[draw(uidNames.length)];
      const sequence = draw(5);
      const method = draw(2) === 0 ? ("CANCEL" as const) : ("REQUEST" as const);
      const mailboxId = mailboxNames[draw(mailboxNames.length)];
      letters.push(invited(`copy-${index}`, { uid, sequence, method }, mailboxId));
    }
    const survivors: ReturnType<typeof invited>[] = [];
    const kept = new Set<string>();
    for (const letter of letters) {
      if (letter.invitation?.method !== "REQUEST") continue;
      const { cancelled, replacedBy } = invitationStandingOf(letter, letters);
      if (cancelled || replacedBy) continue;
      const key = letter.mailboxId + "|" + letter.invitation.uid;
      if (kept.has(key)) continue;
      kept.add(key);
      survivors.push(letter);
    }
    const expected: ReturnType<typeof listed>[number][] = [];
    for (const survivor of survivors) expected.push(...listed([survivor]));
    expect(listed(letters), `seed ${SEED} step ${step}: full rows`).toEqual(expected);
  });
});

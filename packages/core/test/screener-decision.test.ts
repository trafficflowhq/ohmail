import { expect, it } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { cutlineFor, decideScreener, readSenderActivity } from "../src/consent-placement.js";

const gate = "ohmail/Screener";
const address = ["someone", "garden.example"].join("@");

// Generate dates on both sides of the boundary, independently of unread and sibling activity.
function* windows() {
  const now = new Date(Date.UTC(2026, 8, 20));
  let seed = 13579;
  for (let days = 1; days <= 365; days++) {
    seed = (seed * 48271) % 2147483647;
    const opts = { now, baselineAt: new Date(now.getTime() - seed), dormancyDays: days };
    const window = cutlineFor(opts);
    const before = new Date(window.cutoff - seed).toISOString();
    const inside = new Date(window.cutoff + seed).toISOString();
    for (const unread of [true, false]) {
      const letter = { from: { address }, unread, folder: gate, date: before, arrivedAt: before, sortAt: before } as EngineMessage;
      yield { opts, window, inside, letter };
    }
  }
}

it("no later activity can bring an old relay letter or a decided Inbox letter back to Waiting", () => {
  for (const { window, letter } of windows()) {
    for (const active of [true, false]) {
      const input = { letter, window, relay: true, active };
      expect(decideScreener(input).place).toBeNull();
      expect(decideScreener({ ...input, share: true }).place).toBeNull();
      expect(decideScreener({ ...input, letter: { ...letter, placeDecided: true } }).place).toBeNull();
      for (const relay of [true, false]) {
        expect(decideScreener({ ...input, relay, placed: "ohmail/Screened",
          letter: { ...letter, folder: "INBOX", placeDecided: true } }).place).toBe("INBOX");
      }
    }
  }
});

it("old dormant mail stays in History and a new unknown sender waits, including at the cutoff", () => {
  for (const { opts, window, inside, letter } of windows()) {
    const decide = (m: EngineMessage) => decideScreener({
      letter: m, window, active: readSenderActivity([m], opts).get(address) === "active",
    }).place;
    expect(decide(letter)).toBeNull();
    for (const date of [inside, new Date(window.cutoff).toISOString()]) {
      expect(decide({ ...letter, date })).toBe(gate);
      expect(decide({ ...letter, folder: "INBOX", date })).toBe(gate);
      expect(decide({ ...letter, date: null, arrivedAt: date })).toBe(gate);
      // Only a covering queue answer can confirm admission without a mirrored rule.
      const admitted = { ...letter, date, folder: "INBOX" as const };
      expect(decideScreener({ letter: admitted, window, active: true, notWaiting: true }).place).toBe("INBOX");
      expect(decideScreener({ letter: admitted, window, active: true, notWaiting: true, heldAhead: true }).place).toBe(gate);
    }
  }
});

it("an ordinary held letter cannot borrow another letter's activity", () => {
  for (const { opts, window, inside, letter } of windows()) {
    for (const folder of [gate, "INBOX", "ohmail/News", "ohmail/Receipts"] as const) {
      const sibling = { ...letter, date: inside, folder };
      const active = readSenderActivity([letter, sibling], opts).get(address) === "active";
      expect(active).toBe(true);
      expect(decideScreener({ letter, window, active }).place).toBeNull();
      expect(decideScreener({ letter: { ...sibling, folder: gate }, window, active }).place).toBe(gate);
    }
  }
});

it("a move into the Screener preserves a new hold or review but cannot revive old mail", () => {
  for (const { window, letter, inside } of windows()) {
    for (const review of [false, true]) {
      const decided = { ...letter, date: inside, arrivedAt: inside, placeDecided: true as const, ...(review ? { unconfirmedHold: true as const } : {}) };
      expect(decideScreener({ letter: decided, window, active: true, review }).place).toBe(gate);
      expect(decideScreener({ letter: decided, window, active: true, review, relay: true }).place).toBeNull();
      expect(decideScreener({ letter: { ...letter, placeDecided: true }, window, active: true }).place).toBeNull();
    }
  }
});

it("an undated share uses its recording only inside the window and strictly after a known import", () => {
  const now = new Date(Date.UTC(2026, 8, 20));
  const opts = { now, baselineAt: now, dormancyDays: 30 };
  const cutoff = cutlineFor(opts).cutoff;
  const from = { address: ["message", "adobe.com"].join("@"), name: "Sam via Adobe Acrobat" };
  const share = {
    folder: gate, mailboxId: "box", from, subject: "Notes", snippet: "", unread: false,
    date: new Date(cutoff - 86400000).toISOString(), arrivedAt: new Date(cutoff).toISOString(),
  } as EngineMessage;
  const active = (m: EngineMessage, done?: number | null) => readSenderActivity([m], {
    ...opts, firstImportDoneAt: done === undefined ? {} : { box: done === null ? null : new Date(done).toISOString() },
  }).get(from.address);
  expect(active(share, cutoff - 1)).toBe("active");
  expect(active(share, cutoff)).toBe("dormant");
  expect(active(share, null)).toBe("dormant");
  expect(active(share)).toBe("dormant");
  expect(active({ ...share, arrivedAt: new Date(cutoff - 1).toISOString() }, cutoff - 2)).toBe("dormant");
  expect(active({ ...share, sortAt: share.date! }, cutoff - 1)).toBe("dormant");
  expect(active({ ...share, senderCheck: null }, cutoff - 1)).toBe("dormant");
  expect(active({ ...share, placeDecided: true }, cutoff - 1)).toBe("dormant");
  expect(active({ ...share, from: { ...from, name: "Billing" } }, cutoff - 1)).toBe("dormant");
});

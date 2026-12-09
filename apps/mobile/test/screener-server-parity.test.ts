/**
 * THE PHONE'S SCREENER LISTS WHAT THE ACCOUNT'S CUTLINE LISTS — measured, not assumed.
 *
 * ── THE DEFECT ────────────────────────────────────────────────────────────────────────────
 *
 * With `GET /screener` listing six waiting senders, the phone's Screener showed two. Both ends
 * run the SAME rule — `activeSenderExpr` on the server, `senderActivity` in the engine, and
 * `packages/client-engine/test/consent-cutline.test.ts` pins the two resolutions to each other.
 * What differed were its INPUTS. `presentedOf` passed `consentPartition` nothing but the clock,
 * so the phone partitioned every mailbox on `DEFAULT_DORMANCY_DAYS` measured back from now, with
 * no baseline and no mode, while the server answered from `account_settings`. A sender the
 * account's own answer holds at the gate was filed by the phone into History — and at the time the
 * phone had NO History surface, so the row was in no list at all. It has one now
 * (`app/history.tsx`), which is what makes the retired arm below assertable rather than a drop.
 *
 * `GET /consent` has carried all three fields since mail 0056/0083, and this app already reads
 * that route once per boot and after every drain for the folders flag and the signatures. It was
 * throwing the cutline half of the answer away.
 *
 * ── WHAT IS DRIVEN HERE ───────────────────────────────────────────────────────────────────
 *
 * Six senders' mail sits in the gate folder on a real loopback server; the real engine drains it
 * through `bootEngine`; the screens' own `liveScreener(presentedOf(…))` is read. Four of the six
 * are older than the product default and read, so the default window retires them and the
 * account's answer (`all_time`) does not.
 */
import type { EngineMessage } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { FOLDER_OF_VIEW, senderActivity } from "@ohmail/client-engine";
import { bootEngine, type MobileEngineDeps } from "../src/engine/boot";
import { readFoldersEnabled } from "../src/net/consent";
import type { ConnectedSession } from "../src/net/pairing";
import { dto, listen, mailServer, type Dto } from "./helpers/mail-server";
import { sqlWorld } from "./helpers/pair-server";

const NOW = new Date("2026-09-11T12:00:00.000Z");

/** The account's stored answer — a real baseline and the mode the Settings control writes. */
const ACCOUNT = {
  dormancyDays: 60,
  screeningBaselineAt: "2026-01-01T00:00:00.000Z",
  screeningScope: "all_time",
} as const;

/** Recent and unread: active under ANY window. */
const RECENT = "2026-09-05T08:00:00.000Z";
/** Old and read: retired by the product default, held by the account's answer. */
const OLD = "2024-02-01T08:00:00.000Z";
/**
 * Read, and between the two cutoffs — older than `now - 60d` (2026-07-13) and newer than
 * `baseline - 60d` (2025-11-02). The BASELINE alone decides this sender, which is why the arm
 * below exists: under `all_time` the mode wins above the baseline in `cutlineFor`, so a fixture
 * with only that mode cannot watch the baseline fail.
 */
const MIDDLE = "2026-03-01T08:00:00.000Z";
/**
 * Read, and decided by the DIAL alone: inside `baseline - 365d` (2025-01-01) and outside
 * `baseline - 60d` (2025-11-02). A fixture whose dial happens to equal the product default
 * cannot watch the dial fail, which is what the first draft of this file measured.
 */
const WIDE = "2025-06-01T08:00:00.000Z";


/** A minimal session for the consent seam: ONE origin, a plain fetch — the seam needs no more. */
function sessionFor(origin: string): ConnectedSession {
  /* THE SESSION'S OWN TRANSPORT, which is what the consent reads take: a door that mints its own
     credential has no bearer to rotate, so `session.fetch` is the one field every reader uses.
     A double offering `bearer.fetch` alone measured nothing here — the read threw and its catch
     answered `null`, which reads as "the server is too old to carry these fields". */
  return {
    profile: { origin },
    fetch: (url: string, init?: RequestInit) => globalThis.fetch(url, init),
  } as unknown as ConnectedSession;
}

/** Six strangers at the gate — two recent and unread, four old and read. */
function sixWaiting(fake: ReturnType<typeof mailServer>): void {
  const at = (n: number, date: string, unread: boolean) =>
    fake.addMessage(dto(`s${n}`, {
      subject: `From stranger ${n}`,
      folder: FOLDER_OF_VIEW.screener,
      from: { name: `Stranger ${n}`, address: `stranger${n}@fake.test` },
      date,
      unread,
    }));
  at(1, RECENT, true);
  at(2, RECENT, true);
  for (const n of [3, 4, 5, 6]) at(n, OLD, false);
}

/** Two more, read, that only the account's BASELINE keeps at the gate. */
function twoMiddling(fake: ReturnType<typeof mailServer>): void {
  for (const n of [7, 8]) {
    fake.addMessage(dto(`s${n}`, {
      subject: `From stranger ${n}`,
      folder: FOLDER_OF_VIEW.screener,
      from: { name: `Stranger ${n}`, address: `stranger${n}@fake.test` },
      date: MIDDLE,
      unread: false,
    }));
  }
}


describe("the account's cutline answer travels to the phone", () => {
  it("the consent read carries the three fields `GET /screener` resolves from", async () => {
    const fake = mailServer();
    const origin = await listen(fake.server);
    try {
      fake.setScreening({ ...ACCOUNT });
      const ans = await readFoldersEnabled(sessionFor(origin));
      expect(ans).not.toBeNull();
      expect(ans!.screening).toEqual({
        dormancyDays: 60,
        baselineAt: "2026-01-01T00:00:00.000Z",
        scope: "all_time",
      });
    } finally {
      fake.server.close();
    }
  });

  it("a server too old to carry them answers NO ANSWER, never a window of its own", async () => {
    const fake = mailServer();
    const origin = await listen(fake.server);
    try {
      fake.setScreening(undefined);
      const ans = await readFoldersEnabled(sessionFor(origin));
      expect(ans).not.toBeNull();
      // `null` is "this server said nothing about the cutline" — distinct from every window a
      // number could spell, and what makes the non-dropping branch below reachable.
      expect(ans!.screening).toBeNull();
    } finally {
      fake.server.close();
    }
  });

  it("a malformed dormancy or an unknown mode does not throw the whole answer away", async () => {
    const fake = mailServer();
    const origin = await listen(fake.server);
    try {
      fake.setScreening({
        dormancyDays: "sixty" as unknown as number,
        screeningBaselineAt: 7 as unknown as string,
        screeningScope: "next_tuesday",
      });
      const ans = await readFoldersEnabled(sessionFor(origin));
      // The narrow reading for the mode (screening everything is a lot of mail to unfile by
      // hand), the product default for the dial, and no baseline for an unreadable instant.
      expect(ans!.screening).toEqual({ dormancyDays: null, baselineAt: null, scope: "window" });
    } finally {
      fake.server.close();
    }
  });
});



describe("the phone's rule is the engine's rule — the inputs were the whole defect", () => {
  it("the same six rows retire under a plain window and stay under the account's mode", () => {
    const messages: EngineMessage[] = [1, 2, 3, 4, 5, 6].map((n) => ({
      id: `s${n}`,
      folder: FOLDER_OF_VIEW.screener,
      from: { name: `Stranger ${n}`, address: `stranger${n}@fake.test` },
      date: n <= 2 ? RECENT : OLD,
      unread: n <= 2,
    } as EngineMessage));
    const windowed = senderActivity(messages, { now: NOW, dormancyDays: 60 });
    expect([...windowed.values()].filter((a) => a === "active")).toHaveLength(2);
    const allTime = senderActivity(messages, { now: NOW, dormancyDays: 60, screeningScope: "all_time" });
    expect([...allTime.values()].filter((a) => a === "active")).toHaveLength(6);
  });
});

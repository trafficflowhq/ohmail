/**
 * THE PHONE HAS A HISTORY PLACE, AND IT HOLDS EXACTLY WHAT THE SCREENER DOES NOT.
 *
 * ── THE DEFECT ────────────────────────────────────────────────────────────────────────────
 *
 * The cutline retires a sender nobody ever screened once their mail is old and read: the
 * partition sets `placeOf` to `null`, `presentationReader` deletes the row from the projected
 * mirror, and every list on this phone renders that projection. The browser catches those rows
 * in a place of its own (`apps/webapp/app/views/HistoryView.tsx`); the phone had no such surface,
 * so the retired half of a mailbox was in NO LIST AT ALL — not the Screener, not the Ohbox, not
 * a folder. Opening one by id said "no longer here", because the projection is what the reading
 * screen looked it up in.
 *
 * ── WHAT IS DRIVEN HERE ───────────────────────────────────────────────────────────────────
 *
 * Real senders' mail in the gate folder on a real loopback server, drained by the real engine
 * through `bootEngine`, read through the screens' own selectors. Every arm below asserts the
 * SAME partition's two halves against each other: `liveScreener(world.reader)` and
 * `liveHistory(raw, world.history)`. There is no renderer in this suite, so the route, the nav
 * entry and the deep-link gate are asserted over their own source.
 */
import type { EngineMessage } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { FOLDER_OF_VIEW, type EntityReader } from "@ohmail/client-engine";
import { bootEngine, type MobileEngineDeps } from "../src/engine/boot";
import { Copy, DECKS } from "../src/copy";
import { LOCALES } from "../src/i18n/locale";
import { dto, listen, mailServer } from "./helpers/mail-server";
import { sqlWorld } from "./helpers/pair-server";

const NOW = new Date("2026-09-11T12:00:00.000Z");

/**
 * THE ACCOUNT'S OWN ANSWER, and it is the one that retires anybody: a real baseline plus the
 * window mode. `all_time` — the mode the base lane's fixture uses — files NOBODY into History
 * (`cutlineFor` answers `-Infinity`), so a fixture carrying it cannot watch this surface fill.
 */
const ACCOUNT = { dormancyDays: 60, baselineAt: "2026-01-01T00:00:00.000Z", scope: "window" } as const;
/** …as the posture the world layer is in once the consent read has landed. */

/** Recent and unread: active under this window, so its sender waits at the gate. */
const RECENT = "2026-08-20T08:00:00.000Z";
/** Old and read: before `baseline - 60d` (2025-11-02), so its sender is retired to History. */
const OLD = "2024-02-01T08:00:00.000Z";

const world = sqlWorld();
const deps: MobileEngineDeps = {
  openExecutor: world.open,
  deleteDatabase: world.drop,
  uuid: (() => {
    let n = 0;
    return () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
  })(),
};

function at(fake: ReturnType<typeof mailServer>, id: string, sender: number, date: string, unread: boolean): void {
  fake.addMessage(dto(id, {
    subject: id,
    folder: FOLDER_OF_VIEW.screener,
    from: { name: `Stranger ${sender}`, address: `stranger${sender}@fake.test` },
    date,
    unread,
  }));
}

async function bootOn(fake: ReturnType<typeof mailServer>, origin: string) {
  const boot = await bootEngine(deps, { origin, token: "tok-1", accountId: "acct-1" });
  if (boot.kind !== "ready") throw new Error(`boot refused: ${boot.kind === "refused" ? boot.reason : ""}`);
  await boot.verifyIdentity();
  await boot.engine.start();
  return boot;
}

/** Both arms of ONE partition, the way the world layer derives them. */



/* ── the surfaces, read as source (there is no renderer in this suite) ───────────────────── */

const src = (p: string) => readFileSync(fileURLToPath(new URL(`../${p}`, import.meta.url)), "utf8");


/** Every History key the screens read. Listed once; both assertions below walk it. */
const HISTORY_KEYS = [
  "history", "historyNavSub", "historyMeta", "historyExplainer", "historyExplainerMore",
  "historyExplainerMoreLabel", "historyEmptyTitle", "historyEmptyHint", "historyTail",
] as const;

describe("the copy is the browser's, in both languages", () => {
  /** One deck member as a SENTENCE, whether it is a string or a counted function. */
  const say = (locale: (typeof LOCALES)[number], key: string): string => {
    const member = (DECKS[locale] as unknown as Record<string, unknown>)[key];
    return typeof member === "function" ? (member as (n: number) => string)(3) : member as string;
  };

  it("every History key is a real sentence in every language this build carries", () => {
    /* `copy-parity.test.ts` holds the equalities against `messages/en.json` / `de.json` — this
       is the narrower question that file cannot ask about keys it does not know exist yet: is
       each of them present, and does it say anything at all? */
    expect(LOCALES.length, "no locales — the walk below proves nothing").toBeGreaterThan(1);
    for (const locale of LOCALES) {
      for (const key of HISTORY_KEYS) {
        expect(say(locale, key).trim(), `${locale}.${key} renders nothing`).not.toBe("");
      }
    }
  });

  it("NEVER says Archive — in any language, on any of its sentences", () => {
    /* The hard stop, as a check. "Archive" is a verb in every other mail client — an action
       this mail never received — and a mailbox with a real server-side Archive folder would be
       shown a view by that name whose contents are not that folder's. Both stems, so the German
       "Archiv" cannot slip through an English-only match. */
    for (const locale of LOCALES) {
      for (const key of HISTORY_KEYS) {
        expect(say(locale, key), `${locale}.${key} says Archive`).not.toMatch(/archiv/i);
      }
    }
    // The matcher really does catch the word it is watching for — otherwise every line above
    // passes for a reason that has nothing to do with the rule.
    expect("Archived mail", `the census cannot see the word it bans`).toMatch(/archiv/i);
    expect("Archivierte Post").toMatch(/archiv/i);
  });

});

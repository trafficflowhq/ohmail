/** @vitest-environment jsdom */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { installShellEnv, teardownShellEnv, tick } from "./fixtures/live-walk-shell.js";
import { ME, arriveLater, mountThread, msg, openTheRow, patches, settle, theRow } from "./fixtures/thread-read-shell.js";
import { stubThreadLayout, type ThreadLayout } from "./fixtures/thread-layout.js";
import { lettersShown, readingColumn } from "./ohbox/_finders.js";

/**
 * A LETTER FILED INTO A CONVERSATION THE PERSON HAD ALREADY READ. The reported shape: a conversation whose newest
 * letter was read hours ago; a letter of it, written before that newest one, waited in the Screener and is let in
 * now. The row stands in New and names the letter's sender. Opening the row lands on that letter, so it is on screen
 * at once, and never on the newest letter, already read, with the new one off screen above it. A letter that was in
 * the conversation when its newest was read keeps the rule that a conversation opens on its newest.
 */

const at = (n: number): string => new Date(Date.UTC(2026, 7, 3, 8, n)).toISOString();
const DANNY = { name: "Danny", address: "danny@example.invalid" };
const consent = (address: string) => ({
  type: "rule", op: "create", id: `rule_${address}`, seq: 900, updatedAt: at(0),
  entity: {
    id: `rule_${address}`, kind: "sender", match: address, destination: "INBOX", priority: 0,
    provenance: "promoted", enabled: true, stats: { hits: 0, lastHitAt: null, demotions: 0 }, createdAt: at(40), updatedAt: at(40),
  },
});

const squaresColumn = (): HTMLElement | null =>
  [...(readingColumn(document)?.querySelectorAll<HTMLElement>('[role="group"]') ?? [])]
    .find((g) => /^\d+ messages, /.test(g.getAttribute("aria-label") ?? "")) ?? null;
/** The letter the reader stands on: its ring in the column of squares. */
const ring = (): string | undefined => {
  const here = squaresColumn()?.querySelector<HTMLElement>("[data-square][data-here]")?.dataset.square;
  return here === undefined ? undefined : lettersShown(document)[Number(here)];
};

let layout: ThreadLayout;
beforeAll(async () => {
  await import("./_mail-shell.js");
  await import("@ohmail/ui");
}, 120_000);
beforeEach(() => {
  installShellEnv();
  layout = stubThreadLayout();
  window.location.hash = "#/ohbox";
});
afterEach(async () => {
  layout.restore();
  await teardownShellEnv();
  vi.unstubAllGlobals();
});

describe("a letter filed into a conversation already read", () => {
  it("opens the row on the filed letter, on screen, in the conversation it belongs to", async () => {
    const host = await mountThread([
      consent(DANNY.address),
      msg("t1", 0, { unread: false, lastReadAt: at(5) }),
      // Written before the newest, filed in (let through the Screener) after the newest was read.
      msg("f2", 10, { from: DANNY, filedInAt: at(40) }),
      msg("t3", 20, { unread: false, lastReadAt: at(30), openReadAt: at(30) }),
    ]);
    await openTheRow(host);
    await settle();
    expect(lettersShown(document), "the conversation holds the filed letter").toEqual(["t1", "f2", "t3"]);
    expect(ring(), "the reader stands on the filed letter").toBe("f2");
    expect(window.location.hash, "the row opened the filed letter").toBe("#/ohbox/t/f2");
    await layout.passDwell();
    await settle();
    expect(patches.filter((p) => p.via === "glance").map((p) => p.ids), "on screen, it is read").toEqual([["f2"]]);
  }, 30_000);

  it("lands at the end when the unread letter was filed before the last read", async () => {
    const host = await mountThread([
      msg("t1", 0, { unread: false, lastReadAt: at(30) }),
      msg("f2", 10, { filedInAt: at(15) }),
      msg("t3", 20, { folder: "Sent", from: { name: "Me", address: ME }, unread: false }),
    ]);
    await openTheRow(host);
    await settle();
    expect(window.location.hash).toBe("#/ohbox/t/f2");
    expect(lettersShown(document)).toEqual(["t1", "f2", "t3"]);
    expect(ring()).toBe("t3");
  }, 30_000);

  it("filed out again, it leaves the open conversation and its row together", async () => {
    const host = await mountThread([
      consent(DANNY.address),
      msg("t1", 0, { unread: false, lastReadAt: at(5) }),
      msg("f2", 10, { from: DANNY }),
      // Unread, so the open reads it and the next drain is served (the harness serves later drains after a read).
      msg("t3", 20),
    ]);
    await openTheRow(host);
    await layout.passDwell();
    await settle();
    expect(lettersShown(document)).toEqual(["t1", "f2", "t3"]);
    // Screened out on another device: the next drain moves it to Quarantine.
    const out = msg("f2", 10, { from: DANNY, unread: false, folder: "ohmail/Quarantine", updatedAt: at(50) });
    // A seq above every row served at the mount, as the server's next change is.
    arriveLater([{ ...out, op: "move", seq: 10_000, updatedAt: at(50), move: { from: "INBOX", to: "ohmail/Quarantine" } }], ["t1", "f2", "t3"]);
    await tick(20_000);
    await settle();
    expect(lettersShown(document), "the conversation lets it go").toEqual(["t1", "t3"]);
    expect(theRow(host)?.textContent ?? "", "the row no longer names its sender").not.toContain("Danny");
  }, 30_000);

  it("keeps opening on the newest where the unread letter was in the conversation when the newest was read", async () => {
    const host = await mountThread([
      consent(DANNY.address),
      msg("t1", 0, { unread: false, lastReadAt: at(5) }),
      msg("f2", 10, { from: DANNY }),
      msg("t3", 20, { unread: false, lastReadAt: at(30), openReadAt: at(30) }),
    ]);
    await openTheRow(host);
    await settle();
    expect(lettersShown(document)).toEqual(["t1", "f2", "t3"]);
    expect(ring(), "a conversation opens on its newest").toBe("t3");
  }, 30_000);
});

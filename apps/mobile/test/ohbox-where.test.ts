import type { EngineMessage } from "@ohmail/wire";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryMirrorStore, OhmailEngine, type SyncChange, type SyncResponse } from "@ohmail/client-engine";
import { MOBILE_WINDOW } from "../src/engine/boot";
import { setActiveLocale } from "../src/i18n/locale";
import { readMailboxes } from "../src/net/mailboxes";
import { screenerSegParam } from "../src/state/model";

/**
 * THE PHONE'S OHBOX SAYS WHEN MAIL WAS LAST CHECKED AND WHERE IT WENT (row
 * OHBOX-QUIET-READS-AS-STALLED) — the web's line in this app's own words: the facts off the mailbox
 * read, the counts off the projection, the top line's sentence when it has one, and the visit's end
 * decided by a pure step the screen drives.
 */

const src = (rel: string) => readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), "utf8");
const NOW = Date.parse("2026-10-19T12:00:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();

afterEach(() => { setActiveLocale("en"); });

describe("readMailboxes carries the check facts", () => {
  const session = (rows: unknown[]) => ({
    profile: { origin: "https://srv.test", accountId: "a" },
    fetch: vi.fn(async () => ({ status: 200, json: async () => ({ items: rows }) }) as unknown as Response),
  }) as unknown as Parameters<typeof readMailboxes>[0];

  it("forwards lastSyncAt, syncBlockedSince and hostedLastSyncAt, an empty string as null", async () => {
    const out = await readMailboxes(session([
      { id: "m1", address: "a@b.test", lastSyncAt: iso(NOW - 60_000), syncBlockedSince: "", hostedLastSyncAt: null },
      { id: "m2", address: "c@d.test", lastSyncAt: "", syncBlockedSince: iso(NOW - 600_000), hostedLastSyncAt: iso(NOW) },
    ]));
    expect(out?.[0]).toMatchObject({ lastSyncAt: iso(NOW - 60_000), syncBlockedSince: null, hostedLastSyncAt: null });
    expect(out?.[1]).toMatchObject({ lastSyncAt: null, syncBlockedSince: iso(NOW - 600_000), hostedLastSyncAt: iso(NOW) });
  });

  it("adds no key the wire did not send", async () => {
    const [row] = (await readMailboxes(session([{ id: "m1", address: "a@b.test" }])))!;
    expect("lastSyncAt" in row!).toBe(false);
    expect("syncBlockedSince" in row!).toBe(false);
    expect("hostedLastSyncAt" in row!).toBe(false);
  });
});






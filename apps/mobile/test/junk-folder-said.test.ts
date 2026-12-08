import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { Copy } from "../src/copy";
import { readMailboxes } from "../src/net/mailboxes";
import type { ConnectedSession } from "../src/net/pairing";

/**
 * ═══ JUNK-INVISIBLE ON THE PHONE — the same sentence, in the same place ═════════════════════
 *
 * ohmail never mirrors the mail server's own Junk folder, so mail the provider filed there is
 * in no list on this phone either. The More screen's folders group is where somebody looks for
 * a folder they cannot find, so it carries one sentence at its foot naming the folder the
 * roster resolved — and says nothing at all where none was, because a sentence about a folder
 * that may not exist is worse than silence.
 *
 * NO POINTER HERE, deliberately: this app has no Junk window, so the phone states and stops.
 * The webapp's line offers the Screener's Junk segment; offering it on a surface that cannot
 * open it would be the product telling somebody to go somewhere it does not have.
 *
 * The derivation is mirrored from `apps/webapp/app/shell/folders.ts` and driven directly here;
 * the strings' equality with the webapp catalogue lives in `folders-parity.test.ts`.
 *
 * Mutation-checked, each watched red and restored:
 *  · `leaves.size === 1` → always "unnamed"   → the named case;
 *  · drop the `status === "disabled"` skip    → the stood-down case;
 *  · `folderLeafOf(path)` → `path`            → the nested-path case;
 *  · drop the `junkSaid !== null` render gate → the renders-nothing case (source-level).
 */

const at = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const read = (p: string) => readFileSync(at(p), "utf8");


/* ───────────────────────────────────────────────────────── the roster read carries it */

function sessionAnswering(body: unknown): ConnectedSession {
  return {
    profile: { origin: "https://server.test" },
    fetch: () =>
      Promise.resolve(new Response(JSON.stringify(body), {
        status: 200, headers: { "content-type": "application/json" },
      })),
  } as unknown as ConnectedSession;
}

describe("the phone's roster read carries the folder name off the wire", () => {
  it("keeps the path and the status", async () => {
    const rows = await readMailboxes(sessionAnswering({
      items: [{ id: "mb1", address: "a@x.test", status: "connected", junkFolder: "INBOX/Junk" }],
    }));
    expect(rows).toEqual([{
      id: "mb1", address: "a@x.test",
      // The organizer pair the paired-state fix carries: a wire that names no role lands
      // as `null` — "this server said nothing" — and the install comparison as `false`.
      organizerRole: null, organizedBy: null, organizedByThisInstall: false, organizerState: null,
      // Nobody consented on this wire either, and nothing paused it (mail 0135).
      organizeConsentedAt: null, organizerParkedAt: null,
      status: "connected", junkFolder: "INBOX/Junk",
      // Mail 0132's recorded Sent folder; absent on the wire, so `null` here.
      sentFolder: null,
      // The composer's cap input rides the same read; absent on the wire, so `null` here.
      smtpMaxSizeBytes: null,
      // Mail 0115's field rides the same read; absent on the wire, so `null` here.
      firstSyncStopFolder: null,
    }]);
  });

});

/* ──────────────────────────────────────────────────── the surface, at its own source */


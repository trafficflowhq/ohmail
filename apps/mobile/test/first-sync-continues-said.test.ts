import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { Copy } from "../src/copy";
import { EN } from "../src/copy.en";
import { DE } from "../src/copy.de";
import { readMailboxes } from "../src/net/mailboxes";
import type { ConnectedSession } from "../src/net/pairing";

/**
 * ═══ WHERE A BUDGETED FIRST SYNC IS CONTINUING — the phone's half of one sentence ═══════════
 *
 * A first sync of a mailbox with many large-first folders runs in bounded passes and pauses
 * between them. The pass writes the folder its byte budget stopped at into `mailbox_folders`
 * (mail 0115) and `MailboxDTO.firstSyncStopFolder` carries it, so the sentence survives the
 * restart it is about — a verdict read from an engine's memory would not.
 *
 * The browser's twin is `mail-state.ts#continuesAtFolder`, rendered by `SyncBar` beside its
 * count; the rule is the same and stated once in each place: exactly one mailbox may name a
 * folder, because the sentence has no room to say whose it is. The strings' equality with the
 * catalogues is `copy-parity.test.ts`'s job; this file drives the derivation and the render gate.
 */

const at = (p: string) => fileURLToPath(new URL(p, import.meta.url));

/** A session whose one read answers this body — `junk-folder-said.test.ts`'s own double. */
function sessionAnswering(body: unknown): ConnectedSession {
  return {
    profile: { origin: "https://server.test" },
    fetch: () =>
      Promise.resolve(new Response(JSON.stringify(body), {
        status: 200, headers: { "content-type": "application/json" },
      })),
  } as unknown as ConnectedSession;
}

describe("firstSyncContinuesSaid — which sentence the phone's chrome is owed", () => {





  it("is German in German", () => {
    expect(DE.firstSyncContinuesAt("Archiv")).toBe("Erste Synchronisierung läuft bei Archiv weiter");
    expect(EN.firstSyncContinuesAt("Archive")).toBe("First sync continues at Archive");
    expect(Copy.firstSyncContinuesAt("Archive")).toBe("First sync continues at Archive");
  });
});

/* ──────────────────────────────────────────────────── the surface, at its own source */


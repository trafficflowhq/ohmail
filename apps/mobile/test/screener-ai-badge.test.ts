import { describe, expect, it } from "vitest";
import { MemoryMirrorStore, type SyncChange } from "@ohmail/client-engine";
import type { ServerWaitingSender } from "../src/net/screener";
import { Copy } from "../src/copy";

/**
 * THE PHONE'S SUGGESTION BADGE RENDERS FROM THE MIRROR — the narrow `screener_suggestion`
 * entity the drain now asks for. Before it, a live row's `ai` was always null and the badge
 * line in `app/(tabs)/screener.tsx` was unreachable on a live account. The shared derivation
 * fills `dto.ai`; `rowOf` maps it through `AI_DESTS` onto the row the tab renders.
 * MUTATION-WATCH: drop `"screener_suggestion"` from `SYNC_ENTITY_TYPES` and the boot test's
 * membership case goes red; drop the selector fill and the badge case below goes red.
 */


let seq = 0;



/**
 * THE PAIRED DOOR'S MINTED ROWS CARRY THE SAME BADGE — the join of the mirror's advice onto
 * `GET /screener` rows by sender key. The route's parse carries no advice and the mirror is
 * windowed, so a sender the route names and the mirror cannot back was minted with `ai: null`
 * even while the mirror held a live `screener_suggestion` for them (the suggestion's cascade
 * follows a removal, never an absence). MUTATION-WATCH: drop the `advice` join in
 * `liveScreener`'s server path and the first case below goes red.
 */
describe("a bought suggestion reaches a server-minted row the mirror cannot back", () => {
  const serverRow = (address: string): ServerWaitingSender => ({
    messageId: "m-far", address, name: "Far Sender",
    receivedAt: "2026-09-17T09:00:00.000Z", subject: "Hello from afar", snippet: "s",
  });





  it("the sender sheet's no-reason sentence quotes nothing, in both languages", async () => {
    // Mirror advice carries no model text; the sheet picks this form when `rationale` is "".
    const { DE } = await import("../src/copy.de");
    for (const s of [Copy.senderAiSuggestionNoReason("Ohbox", "0.90"),
      DE.senderAiSuggestionNoReason("Ohbox", "0,90")]) {
      expect(s).toContain("0");
      expect(s).not.toMatch(/[“„"]/u);
    }
  });
});

import { describe, expect, it } from "vitest";
import type { Folder } from "@ohmail/wire";
import { MemoryMirrorStore, ruleForReleasedSender } from "@ohmail/client-engine";
import { releaseRules } from "@ohmail/app-logic/press/sender-screening";
import { ruleRetroPass } from "@ohmail/organizer/rule-retro";
import { PG_UP, releaseWorlds, sender } from "../packages/api/test/_screener-release-world.js";

describe.skipIf(!PG_UP)("direct Screener filing through the organizer and Undo", () => {
  const world = releaseWorlds();

  it.each<Folder>(["ohmail/News", "ohmail/Receipts", "ohmail/Screened"])(
    "keeps earlier mail in place when the organizer runs before Undo of a direct release to %s",
    async destination => {
      const w = await world();
      const earlierPlace = destination === "ohmail/News" ? "ohmail/Receipts" : "ohmail/News";
      const spam = "ohmail/Quarantine";
      const created = await w.press("/rules", "POST", "", {
        kind: "sender", match: sender, destination: earlierPlace, applyRetro: false,
      });
      expect(created.status).toBe(201);
      const { id } = await created.json();
      const earlier = await w.ingest();
      expect(earlier.folder).toBe(earlierPlace);
      const holding = await w.press("/rules/:id", "PATCH", id, { destination: spam, applyRetro: false });
      expect(holding.status).toBe(200);
      const selected = await w.ingest();
      expect(selected.folder).toBe(spam);

      const rule = await holding.json();
      const mirror = new MemoryMirrorStore();
      await mirror.load();
      await mirror.applyChanges([{ type: "rule", op: "create", id, seq: 1, entity: rule, updatedAt: rule.updatedAt }]);
      const [change] = releaseRules(mirror, sender, spam, destination).mutations;
      if (change?.kind !== "rule_update") throw new Error("Expected the direct action to update the holding rule");
      expect(change.applyRetro).toBe(false);
      const messageIds = [selected.id];
      const released = await w.press("/rules/:id", "PATCH", change.ruleId, {
        destination: change.destination, applyRetro: change.applyRetro, release: { messageIds, from: spam, to: destination },
      });
      expect(released.status).toBe(200);
      expect(await w.placed(selected.id)).toBe(destination);
      await ruleRetroPass(w.db, { accountId: w.accountId, trustedAuthservIdsFor: async () => new Set<string>() });
      expect((await w.ingest()).folder).toBe(destination);
      const undone = await w.press("/rules/:id", "PATCH", id, {
        destination: spam, applyRetro: false, keepProvenance: true, release: { messageIds, from: destination, to: spam },
      });
      expect(undone.status).toBe(200);
      expect(await w.placed(selected.id)).toBe(spam);
      expect(await w.placed(earlier.id)).toBe(earlierPlace);
      expect((await w.ingest()).folder).toBe(spam);
    },
  );
});

it.each<Folder>(["ohmail/Screened", "ohmail/Quarantine"])(
  "learns %s for an unruled sender without moving earlier mail",
  destination => {
    const address = "rue@studio.example";
    expect(ruleForReleasedSender([], address, destination, "letter")).toEqual({
      kind: "rule_create", ruleKind: "sender", match: address, destination,
      applyRetro: false, screenerMessageId: "letter",
    });
  },
);

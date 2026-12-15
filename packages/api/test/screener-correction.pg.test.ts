import { describe, expect, it } from "vitest";
import { PG_UP, releaseWorlds, sender } from "./_screener-release-world.js";

const screened = "ohmail/Screened";
const spam = "ohmail/Quarantine";

describe.skipIf(!PG_UP)("correcting a held sender", () => {
  const world = releaseWorlds();

  it.each([ [screened, spam], [spam, screened] ] as const)(
    "changes the rule and named letters from %s to %s together and restores both",
    async (from, to) => {
      const w = await world();
      const first = await w.ingest();
      const decided = await w.press("/screener/:id", "POST", first.id, { decision: "no", dest: from });
      const { createdRuleId } = await decided.json();
      const later = await w.ingest();
      expect(later.folder).toBe(from);
      const messageIds = [first.id, later.id];
      const change = (source: string, destination: string) =>
        w.press("/rules/:id", "PATCH", createdRuleId, {
          destination, applyRetro: false, release: { messageIds, from: source, to: destination },
        });
      expect((await change(from, to)).status).toBe(200);
      expect(await Promise.all(messageIds.map(w.placed))).toEqual([to, to]);
      const during = await w.ingest();
      expect(during.folder).toBe(to);
      expect((await change(to, from)).status).toBe(200);
      expect(await Promise.all(messageIds.map(w.placed))).toEqual([from, from]);
      expect(await w.placed(during.id)).toBe(to);
      expect((await w.ingest()).folder).toBe(from);
    },
  );

  it("removes only the sender exception when undoing a correction under a domain rule", async () => {
    const w = await world();
    const first = await w.ingest();
    await w.press("/screener/:id", "POST", first.id, { decision: "no", scope: "domain" });
    const changed = await w.press("/rules", "POST", "", {
      kind: "sender", match: sender, destination: spam, applyRetro: false,
      release: { messageIds: [first.id], from: screened, to: spam },
    });
    expect(changed.status).toBe(201);
    expect((await w.ingest()).folder).toBe(spam);
    const { id } = await changed.json();
    const undone = await w.press("/rules/:id", "DELETE", id, {
      release: { messageIds: [first.id], from: spam, to: screened },
    });
    expect(undone.status).toBe(204);
    expect(await w.placed(first.id)).toBe(screened);
    expect((await w.ingest()).folder).toBe(screened);
  });
});

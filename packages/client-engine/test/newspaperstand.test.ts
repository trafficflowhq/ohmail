import { describe, expect, it } from "vitest";
import type { Folder, RuleEntity } from "@ohmail/wire";
import { ruleForReleasedSender } from "../src/rules-shown.js";

const sender = "birch@example.com";

/** A stored bare sender rule for the synthetic sender, filed where `destination` says. */
const rule = (destination: Folder): RuleEntity => ({
  id: "r",
  kind: "sender",
  match: sender,
  destination,
  priority: 1,
  provenance: "manual",
  enabled: true,
  subjectContains: null,
  bodyContains: null,
  stats: { hits: 0, lastHitAt: null, demotions: 0 },
  createdAt: "2026-05-01T00:00:00Z",
  updatedAt: "2026-05-01T00:00:00Z",
});

describe("releasing a sender from spam", () => {
  it("sees a rule already in force under the old News spelling", () => {
    // The legacy News name means the News pile: a stored ohmail/Reads rule already files here.
    expect(ruleForReleasedSender([rule("ohmail/Reads" as Folder)], sender, "ohmail/News", "m")).toBeNull();
    expect(ruleForReleasedSender([rule("ohmail/News")], sender, "ohmail/News", "m")).toBeNull();
  });

  it("still asks for a new rule when nothing files at the pile", () => {
    const created = ruleForReleasedSender([rule("ohmail/Receipts")], sender, "ohmail/News", "m");
    expect(created).not.toBeNull();
    expect(created?.kind).toBe("rule_create");
    expect(created?.ruleKind).toBe("sender");
    expect(created?.match).toBe(sender);
    expect(created?.destination).toBe("ohmail/News");
    expect(created?.applyRetro).toBe(false);
    expect(created?.screenerMessageId).toBe("m");
  });
});
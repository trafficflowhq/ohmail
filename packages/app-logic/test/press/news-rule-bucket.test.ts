import { expect, it } from "vitest";
import type { RuleEntity } from "@ohmail/wire";
import { groupByDestination } from "../../src/press/rule-list.js";

/** A rule fixture that carries only what grouping reads, cast for the legacy spellings. */
const rule = (destination: string): RuleEntity =>
  ({
    id: `rule-${destination}`,
    kind: "sender",
    match: "shop.example",
    destination,
  }) as unknown as RuleEntity;

const old = rule("ohmail/Reads");
const fresh = rule("ohmail/News");
const inbox = rule("INBOX");

it("the legacy spelling joins the canonical News bucket, canonical order first", () => {
  const groups = groupByDestination([old, fresh, inbox]);
  expect(groups.map((g) => g.destination)).toEqual(["INBOX", "ohmail/News"]);
  expect(groups[1].rules).toEqual([old, fresh]);
});

it("kept original objects mean the reader still sees the stored spelling", () => {
  const groups = groupByDestination([old, fresh, inbox]);
  expect(groups[1].rules[0]).toBe(old);
  expect(groups[1].rules[0].destination).toBe("ohmail/Reads");
  expect(groups[1].rules[1]).toBe(fresh);
});

it("other folders ending in the legacy name stay their own buckets, in first-seen order", () => {
  const workLegacy = rule("Work/Reads");
  const workNew = rule("Work/News");
  const groups = groupByDestination([workLegacy, workNew]);
  expect(groups.map((g) => g.destination)).toEqual(["Work/Reads", "Work/News"]);
  expect(groups[0].rules).toEqual([workLegacy]);
  expect(groups[1].rules).toEqual([workNew]);
});

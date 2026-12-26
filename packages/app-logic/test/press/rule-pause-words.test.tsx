/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import type { WaitingOnOrganizerView } from "@ohmail/client-engine";
import { useRuleDescriptions } from "../../src/press/rule-descriptions.js";
import { ruleDate } from "../../src/press/rule-list.js";
import type { RuleWords } from "../../src/press/rule-management.js";

/** The words stand-in: the key and what it names. */
const words: RuleWords = (key, values) => [key, values?.holder, values?.date].filter(Boolean).join(" ");

const stamp = new Date(Date.UTC(2026, 0, 1)).toISOString();

const waiting = (target: WaitingOnOrganizerView["target"]): WaitingOnOrganizerView => ({
  requestId: "request-1",
  kind: "rule.update",
  state: "pending",
  holder: { name: "Desk" },
  mailboxId: null,
  decidedAt: stamp,
  refusedReason: null,
  target,
  ruleId: null,
  messageId: null,
  slow: false,
});

const line = (target: WaitingOnOrganizerView["target"]) => {
  const { result } = renderHook(() => useRuleDescriptions([], [], [], true, words));
  return result.current.apartLine(waiting(target)).line;
};

afterEach(cleanup);

it("a pending update with no destination waits on the group, not a removal", () => {
  const target = {
    rule: { kind: "domain", match: "example.invalid", subjectContains: null, bodyContains: null },
  };
  expect(line(target)).toBe(`waitingGroup Desk · ${ruleDate(stamp)}`);
});

it("an update naming a destination still speaks of a change", () => {
  const target = {
    rule: { kind: "domain", match: "example.invalid", subjectContains: null, bodyContains: null },
    destination: "INBOX",
  };
  expect(line(target)).toMatch(/^waitingChange /);
});

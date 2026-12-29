/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import type { WaitingOnOrganizerView } from "@ohmail/client-engine";
import { useRuleDescriptions } from "../../src/press/rule-descriptions.js";
import type { RuleWords } from "../../src/press/rule-management.js";

/** The words stand-in: catalogued keys name the parts they were given. */
const words: RuleWords = (key, values) => {
  if (key === "whatSubject") return `${values?.base} ${values?.term}`;
  if (key === "whatBody") return `${values?.base} ${values?.body}`;
  if (key.startsWith("what.")) return `${values?.match}`;
  return key;
};

const stamp = new Date(Date.UTC(2026, 0, 1)).toISOString();

const create = (target: WaitingOnOrganizerView["target"]): WaitingOnOrganizerView => ({
  requestId: "request-1",
  kind: "rule.create",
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

const apart = (target: WaitingOnOrganizerView["target"]) => {
  const { result } = renderHook(() => useRuleDescriptions([], [], [], true, words));
  return result.current.apartLine(create(target));
};

afterEach(cleanup);

it("two terms on one sender read apart, not only the address", () => {
  const first = apart({
    rule: { kind: "sender", match: "team@example.org", subjectContains: "Invoice", bodyContains: null },
    destination: "INBOX",
  });
  expect(first.who ?? first.what).toBe("team@example.org Invoice");
  const second = apart({
    rule: { kind: "sender", match: "team@example.org", subjectContains: "Newsletter", bodyContains: null },
    destination: "INBOX",
  });
  expect(second.who ?? second.what).toBe("team@example.org Newsletter");
});

it("a body-only term is named too", () => {
  const row = apart({
    rule: { kind: "sender", match: "team@example.org", subjectContains: null, bodyContains: "Budget" },
    destination: "INBOX",
  });
  expect(row.who ?? row.what).toBe("team@example.org Budget");
});

it("a share without terms shows its service, not its stored key", () => {
  const row = apart({
    rule: { kind: "share", match: "dropbox:sam@example.org", subjectContains: null, bodyContains: null },
    destination: "INBOX",
  });
  expect(row.who ?? row.what).toBe("sam@example.org (Dropbox)");
});

it("an ordinary sender with no terms keeps who", () => {
  const row = apart({
    rule: { kind: "sender", match: "team@example.org", subjectContains: null, bodyContains: null },
    destination: "INBOX",
  });
  expect(row.who).toBe("team@example.org");
});

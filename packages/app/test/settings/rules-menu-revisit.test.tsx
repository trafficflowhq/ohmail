/** @vitest-environment jsdom */
import type { ReactNode } from "react";
import { renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { RuleDTO } from "@ohmail/wire";
import { TextProvider } from "../../src/text/index.js";
import { useRulesSummary } from "../../src/settings/rules/summary.js";
import en from "../../messages/settings-menu.en.json" with { type: "json" };

const state = { settled: true, owed: false };
let rules: RuleDTO[] = [];
const actingCalls = vi.hoisted(() => vi.fn());

vi.mock("@ohmail/app-logic/mail-state", () => ({
  useMailState: () => ({ mailboxes: null, state }),
}));
vi.mock("@ohmail/app-logic/press/rule-settings", async (importOriginal) => {
  const real = await importOriginal<typeof import("@ohmail/app-logic/press/rule-settings")>();
  return { ...real, useRuleSettings: () => ({ data: { rules } }) };
});
vi.mock("@ohmail/app-logic/press/rules-standing", () => ({ actingRules: actingCalls }));
actingCalls.mockImplementation(() => ({ shown: rules }));

const rule = (id: string): RuleDTO => ({
  id,
  kind: "sender",
  match: `${id}@example.org`,
  destination: "INBOX",
  priority: 1,
  provenance: "manual",
  enabled: true,
  subjectContains: null,
  bodyContains: null,
  stats: { hits: 0, lastHitAt: null, demotions: 0 },
  createdAt: "2026-11-02T00:00:00Z",
  updatedAt: "2026-11-02T00:00:00Z",
  retro: { requestedAt: null, doneAt: null, from: null },
  byOhmail: false,
});

const wrapper = ({ children }: { children: ReactNode }) => (
  <TextProvider locale="en" messages={en} timeZone="UTC">
    {children}
  </TextProvider>
);

it("counts the rules once and counts again only when they change", () => {
  rules = [rule("one")];
  const { result, rerender } = renderHook(() => useRulesSummary(), { wrapper });
  expect(result.current?.detail).toBe("Ohbox 1");
  expect(result.current?.count).toBe("1");
  rerender();
  expect(result.current?.detail).toBe("Ohbox 1");
  expect(actingCalls).toHaveBeenCalledTimes(1);

  rules = [rule("two"), rule("three")];
  rerender();
  expect(result.current?.detail).toBe("Ohbox 2");
  expect(actingCalls).toHaveBeenCalledTimes(2);

  state.owed = true;
  rerender();
  expect(result.current).toBeNull();
});

/** @vitest-environment jsdom */
import type { SubjectRulePartProps } from "@ohmail/app/screener";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { WebScreenerSubjectRule } from "../app/(product)/mailbox/WebScreenerSubjectRule";

/**
 * THE AUDIT PANEL NAMES WHOSE LETTERS IT ACTUALLY OPENED — the screening result read for this
 * letter, not the sender address the card was opened from. A folded conversation whose newest
 * letter belongs to one sender must not announce another sender over its rows.
 */

const world = vi.hoisted(() => ({ screening: null as unknown }));

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));
vi.mock("../app/shell/decision-copy", () => ({ usePileNames: () => ({}) }));
vi.mock("../app/screening/SubjectRuleSheet", () => ({ SubjectRuleSheet: () => null }));
vi.mock("../app/screening/SenderAuditPanel", () => ({
  SenderAuditPanel: ({ state }: { state: { title: string; rows: readonly { id: string }[] } }) =>
    createElement("div", null, state.title, " ", state.rows.map((row) => row.id).join(" ")),
}));
vi.mock("@ohmail/app-logic/engine/context", () => ({ useEngine: () => ({ read: () => ({}) }) }));
vi.mock("@ohmail/app-logic/consent", () => ({ usePartition: () => ({}) }));
vi.mock("@ohmail/app-logic/mail-state", () => ({ useMailState: () => ({}) }));
vi.mock("@ohmail/app/frame", () => ({
  usePress: () => ({ mutateSetAndReport: async () => {} }),
  useReport: () => () => {},
  useScopeHere: () => "team",
}));
vi.mock("@ohmail/app-logic/session/sync-scheduler", () => ({
  mirrorOwnerOf: () => "team",
  confirmedSyncEngine: (engine: unknown) => engine,
}));
vi.mock("@ohmail/app-logic/press/sender-screening", () => ({
  isOwnSubject: () => false,
  senderScreening: () => world.screening,
  worstStatus: () => null,
}));

const screeningOf = (messages: { accountId: string; id: string }[]) => ({
  address: "corvid@two.test",
  name: null,
  scopes: { sender: { messages }, domain: { messages } },
});

function propsFor(over: Partial<SubjectRulePartProps>): SubjectRulePartProps {
  return {
    messageId: "corvid-letter",
    senderAddress: "holder@one.test",
    anchor: { current: null },
    eligible: false,
    cardOpen: false,
    domainScope: false,
    auditOpen: true,
    onAudit: () => {},
    open: false,
    onOpen: () => {},
    onClose: () => {},
    children: () => null,
    ...over,
  };
}

const renderWith = (over: Partial<SubjectRulePartProps> = {}) =>
  renderToStaticMarkup(createElement(WebScreenerSubjectRule, propsFor(over)));

describe("the audit panel names whose letters it opened", () => {
  it("names the screening's own address over the letter's rows, not the prop it was opened with", () => {
    world.screening = screeningOf([{ accountId: "team", id: "corvid-letter" }]);
    expect(renderWith()).toContain("corvid@two.test corvid-letter");
    expect(renderWith()).not.toContain("holder@one.test");
  });

  it("labels the domain in the domain scope, and reads the same when the prop already matches", () => {
    world.screening = screeningOf([{ accountId: "team", id: "corvid-letter" }]);
    expect(renderWith({ domainScope: true })).toContain("@two.test corvid-letter");
    expect(renderWith({ senderAddress: "corvid@two.test" })).toContain("corvid@two.test corvid-letter");
  });
});
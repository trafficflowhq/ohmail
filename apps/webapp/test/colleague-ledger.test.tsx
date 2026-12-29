/** @vitest-environment jsdom */
import type { SubjectRulePartProps } from "@ohmail/app/screener";
import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { WebScreenerSubjectRule } from "../app/(product)/mailbox/WebScreenerSubjectRule";

/**
 * A company domain on the audit card must leave out the person's own mail: their Sent copy shares
 * the domain but is not a colleague. The card reads the real screening with the account's own
 * addresses, so the domain list shows only the others.
 */

const world = vi.hoisted(() => ({
  messages: [] as {
    accountId: string; id: string; mailboxId: string; folder: string;
    from: { address: string; name: string | null }; subject: string; snippet: string;
    date: string; sortAt: string;
  }[],
  ownAddresses: [] as string[],
}));

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));
vi.mock("../app/shell/decision-copy", () => ({ usePileNames: () => ({}) }));
vi.mock("../app/screening/SubjectRuleSheet", () => ({ SubjectRuleSheet: () => null }));
vi.mock("../app/screening/SenderAuditPanel", () => ({
  SenderAuditPanel: ({ state }: { state: { rows: readonly { id: string }[] } }) =>
    createElement(Fragment, null, state.rows.map((row) => row.id).join(" ")),
}));
vi.mock("@ohmail/app-logic/engine/context", () => ({
  useEngine: () => ({
    read: () => ({
      get: (type: string, id: string) =>
        type === "message" ? world.messages.find((message) => message.id === id) : undefined,
      list: (type: string) => (type === "message" ? world.messages : []),
    }),
  }),
}));
vi.mock("@ohmail/app-logic/consent", () => ({ usePartition: () => ({ ownAddresses: world.ownAddresses }) }));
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

const atCompany = (local: string) => [local, "example.test"].join("@");

function seedWorld() {
  const hour = (n: number) => `2026-12-28T${String(n).padStart(2, "0")}:00:00Z`;
  const letter = (id: string, local: string, folder: string, ms: number) => ({
    accountId: "team", id, mailboxId: "box", folder,
    from: { address: atCompany(local), name: null }, subject: id, snippet: "",
    date: hour(ms), sortAt: hour(ms),
  });
  // Descending hourly order, my Sent copy between the two colleagues.
  world.messages = [
    letter("letter-colleague", "colleague", "ohmail/Screener", 9),
    letter("letter-mine", "me", "Sent", 8),
    letter("letter-coworker", "coworker", "ohmail/Screener", 7),
  ];
  world.ownAddresses = [atCompany("me")];
}

function propsFor(over: Partial<SubjectRulePartProps>): SubjectRulePartProps {
  return {
    messageId: "letter-colleague",
    senderAddress: atCompany("colleague"),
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

describe("the company audit list leaves out my own sent mail", () => {
  it("in the domain scope shows the colleague and the coworker, newest first", () => {
    seedWorld();
    expect(renderWith({ domainScope: true })).toBe("letter-colleague letter-coworker");
  });

  it("in the sender scope shows just the colleague", () => {
    seedWorld();
    expect(renderWith()).toBe("letter-colleague");
  });
});
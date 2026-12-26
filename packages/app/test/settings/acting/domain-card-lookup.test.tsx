/** @vitest-environment jsdom */
import { type ComponentProps } from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { BrowserRulesPane } from "../../../src/settings/browser/RulesSettings.js";
import { rulesShown } from "../../../src/settings/rules/model.js";
import type { RulesModel } from "../../../src/settings/rules/index.js";

const hoisted = vi.hoisted(() => ({
  rules: [
    {
      id: "example.org",
      kind: "domain" as const,
      match: "example.org",
      destination: "INBOX",
      priority: 0,
      provenance: "manual" as const,
      enabled: true,
    },
    {
      id: "xn--bcher-kva.example",
      kind: "domain" as const,
      match: "xn--bcher-kva.example",
      destination: "INBOX",
      priority: 0,
      provenance: "manual" as const,
      enabled: true,
    },
    {
      id: "sam@example.org",
      kind: "sender" as const,
      match: "sam@example.org",
      destination: "INBOX",
      priority: 0,
      provenance: "manual" as const,
      enabled: true,
    },
  ],
  pane: vi.fn(),
}));

vi.mock("../../../src/settings/rules/index.js", () => ({
  RulesPane: (props: { model: RulesModel }) => {
    hoisted.pane(props);
    return null;
  },
}));
vi.mock("@ohmail/app-logic/press/rule-descriptions", () => ({
  useRuleDescriptions: () => ({ rules: hoisted.rules, apart: [], factsOf: () => ({}) }),
}));
vi.mock("@ohmail/app-logic/press/rule-settings", () => ({
  canonicalDestination: (folder: string) => folder,
  PROFILE_RULES_SENT_MAX: 100,
  ruleDestinationPile: () => "ohbox",
  useRuleSettings: () => ({ data: { rules: hoisted.rules } }),
}));
vi.mock("../../../src/frame/index.js", () => ({ usePlaceLiveArgs: () => ({}) }));
vi.mock("../../../src/reader/contact/Contact.js", () => ({
  useOpenCard: () => [null],
  ContactDetails: () => null,
}));
vi.mock("../../../src/text/index.js", () => ({ useText: () => (key: string) => key }));
vi.mock("@ohmail/app-logic/engine/context", () => ({ useEngine: () => ({}) }));
vi.mock("@ohmail/app-logic/mail-state", () => ({ useMailState: () => ({}) }));
vi.mock("@ohmail/app-logic/press/rules-posture", () => ({ rulesPostureOf: () => ({}) }));
vi.mock("@ohmail/app-logic/press/rule-management", () => ({ useRuleActions: () => ({}) }));
vi.mock("@ohmail/app-logic/session/day-clock", () => ({ useNowAt: () => Date.now }));

afterEach(cleanup);

it("both domain rows answer to the @ label the card shows", () => {
  render(<BrowserRulesPane {...({} as ComponentProps<typeof BrowserRulesPane>)} />);
  const model = hoisted.pane.mock.calls[0]![0].model;
  const ids = (query: string) => rulesShown(model, query, "all").map((r) => r.id);
  expect(ids("@example.org")).toEqual(["example.org", "sam@example.org"]);
  expect(ids("@bücher.example")).toEqual(["xn--bcher-kva.example"]);
  expect(ids("@xn--bcher-kva.example")).toEqual(["xn--bcher-kva.example"]);
  expect(ids("@sam@example.org")).toEqual([]);
});

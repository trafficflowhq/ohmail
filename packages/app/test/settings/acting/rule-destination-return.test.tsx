/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { RulesPane, rulesStates, type RuleItem, type RulesModel } from "../../../src/settings/rules/index.js";
import { drawn, said } from "./words.js";

afterEach(cleanup);

const r = (key: string) => said("en", "rules", key);

const rule = (id: string, who: string, folder: string): RuleItem => ({
  id,
  who,
  person: { name: who.split("@")[0]!, address: who },
  what: `Mail from ${who}`,
  folder,
  place: folder === "INBOX" ? "Ohbox" : "News",
  origin: "from a Screener decision · 14 Nov 2026",
  byOhmail: false,
  notes: [],
  outranked: false,
  queued: false,
  places: [],
  finds: who.toLowerCase(),
});
const ANNA = rule("r1", "anna.test", "INBOX");
const BEN = rule("r2", "ben.test", "ohmail/News");
const FACETS = [
  { folder: "INBOX", name: "Ohbox" },
  { folder: "ohmail/News", name: "News" },
];
const STATES = rulesStates({
  rules: [ANNA, BEN],
  intro: null,
  introHeld: "Held by the laptop.",
  facets: FACETS,
  waiting: [],
  refusal: { lead: r("toastRevokeFailed"), why: null },
  locked: "",
});
const model = (rules: readonly RuleItem[], facets: RulesModel["facets"] = FACETS): RulesModel => ({
  ...STATES.rest.model,
  rules,
  facets,
});

const filter = () => within(screen.getByRole("group", { name: r("facetLabel") }));
const pressed = (name: string) => filter().getByRole("button", { name }).getAttribute("aria-pressed");
const bodyText = () => document.body.textContent ?? "";

describe("the filter across fresh models", () => {
  it("rests on All while a filtered place is gone, and stays there when it returns", () => {
    const view = drawn(<RulesPane model={model([ANNA, BEN])} />);
    fireEvent.click(filter().getByRole("button", { name: "News" }));
    expect(pressed("News")).toBe("true");
    expect(bodyText()).toContain("ben.test");
    expect(bodyText()).not.toContain("anna.test");
    view.rerender(<RulesPane model={model([ANNA], [FACETS[0]!])} />);
    expect(pressed("All")).toBe("true");
    view.rerender(<RulesPane model={model([ANNA, BEN])} />);
    expect(pressed("All")).toBe("true");
    expect(bodyText()).toContain("anna.test");
    expect(bodyText()).toContain("ben.test");
  });

  it("keeps a still available filter across fresh model objects", () => {
    const view = drawn(<RulesPane model={model([ANNA, BEN])} />);
    fireEvent.click(filter().getByRole("button", { name: "News" }));
    view.rerender(<RulesPane model={model([ANNA, BEN])} />);
    expect(pressed("News")).toBe("true");
    expect(bodyText()).toContain("ben.test");
    expect(bodyText()).not.toContain("anna.test");
  });
});

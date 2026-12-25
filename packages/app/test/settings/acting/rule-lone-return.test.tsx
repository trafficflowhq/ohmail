/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { RulesPane, rulesStates, type RuleItem } from "../../../src/settings/rules/index.js";
import { drawn, said } from "./words.js";

afterEach(cleanup);

const r = (key: string, lang: "en" | "de" = "en") => said(lang, "rules", key);

const rule = (id: string, who: string): RuleItem => ({
  id,
  who,
  person: null,
  what: `Mail from ${who}`,
  folder: "INBOX",
  place: "Ohbox",
  origin: "from a Screener decision · 14 Nov 2026",
  byOhmail: false,
  notes: [],
  outranked: false,
  queued: false,
  places: [{ folder: "INBOX", name: "Ohbox", current: true }],
  finds: who.toLowerCase(),
});
const BOTH = [rule("ra", "anna.test"), rule("rb", "ben.test")];
const ONE = [BOTH[1]!];
const STATES = rulesStates({
  rules: BOTH,
  intro: null,
  introHeld: "Held by the laptop.",
  facets: [{ folder: "INBOX", name: "Ohbox" }],
  waiting: [],
  refusal: { lead: r("toastRevokeFailed"), why: "The laptop is not answering." },
  locked: "This computer reads; the laptop organizes.",
});

describe("when the list drops below two rules", () => {
  it.each(["en", "de"] as const)("clears the search so the last rule stays listed, in %s", (lang) => {
    const view = drawn(<RulesPane model={STATES.rest.model} />, lang);
    fireEvent.change(screen.getByRole("searchbox", { name: r("searchLabel", lang) }), {
      target: { value: "anna" },
    });
    expect(screen.getByRole("group", { name: "Mail from anna.test" })).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Mail from ben.test" })).toBeNull();
    view.rerender(<RulesPane model={{ ...STATES.rest.model, rules: ONE }} />);
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(screen.getByRole("group", { name: "Mail from ben.test" })).toBeTruthy();
  });

  it("brings back an empty search when a second rule returns, and search still works with two rules", () => {
    const view = drawn(<RulesPane model={STATES.rest.model} />);
    fireEvent.change(screen.getByRole("searchbox", { name: r("searchLabel") }), {
      target: { value: "anna" },
    });
    view.rerender(<RulesPane model={{ ...STATES.rest.model, rules: ONE }} />);
    view.rerender(<RulesPane model={STATES.rest.model} />);
    const box = screen.getByRole("searchbox", { name: r("searchLabel") });
    expect((box as HTMLInputElement).value).toBe("");
    expect(screen.getByRole("group", { name: "Mail from anna.test" })).toBeTruthy();
    expect(screen.getByRole("group", { name: "Mail from ben.test" })).toBeTruthy();
    fireEvent.change(box, { target: { value: "ben" } });
    expect(screen.getByRole("group", { name: "Mail from ben.test" })).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Mail from anna.test" })).toBeNull();
  });
});

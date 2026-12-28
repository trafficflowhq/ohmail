/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { RulesPane, rulesStates, type RuleItem } from "../../../src/settings/rules/index.js";
import { drawn, said } from "./words.js";

afterEach(cleanup);

const r = (key: string) => said("en", "rules", key);

const rule: RuleItem = {
  id: "r1",
  who: "domain.test",
  person: null,
  what: "Mail from anyone at domain.test",
  folder: "INBOX",
  place: "Ohbox",
  origin: "from a Screener decision · 14 Nov 2026",
  byOhmail: false,
  notes: [],
  outranked: false,
  queued: false,
  places: [
    { folder: "INBOX", name: "Ohbox", current: true },
    { folder: "ohmail/News", name: "News", current: false },
  ],
  finds: "domain.test",
};
const STATES = rulesStates({
  rules: [rule],
  intro: null,
  introHeld: "Held by the laptop.",
  facets: [
    { folder: "INBOX", name: "Ohbox" },
    { folder: "ohmail/News", name: "News" },
  ],
  waiting: [],
  refusal: { lead: r("toastRevokeFailed"), why: null },
  locked: "",
});

const destination = () => screen.getByRole("button", { name: r("filesInto").replace("{place}", "Ohbox") });

describe("the destination word of a rule", () => {
  it("announces the dialog it opens, not a menu", () => {
    drawn(<RulesPane model={STATES.rest.model} />);
    const button = destination();
    expect(button.getAttribute("aria-haspopup")).toBe("dialog");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(button);
    const dialog = screen.getByRole("dialog");
    expect(button.getAttribute("aria-haspopup")).toBe(dialog.getAttribute("role"));
    expect(button.getAttribute("aria-expanded")).toBe("true");
  });

  it("closes on Escape and lets the word collapse again", () => {
    drawn(<RulesPane model={STATES.rest.model} />);
    const button = destination();
    fireEvent.click(button);
    expect(screen.getByRole("dialog")).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(button.getAttribute("aria-expanded")).toBe("false");
  });
});

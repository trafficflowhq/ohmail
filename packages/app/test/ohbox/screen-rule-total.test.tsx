/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { at, msg, ohbox } from "./ohbox-world.js";
import { wideWindow } from "./setup.js";

beforeEach(wideWindow);
afterEach(cleanup);

const three = () =>
  ["a", "b", "c", "d"].map((id, i) => msg({ id, subject: id.toUpperCase(), date: at(10 - i) }));
const pick = (name: string) => fireEvent.click(screen.getByRole("button", { name }), { metaKey: true });

describe("the confirmation's rule count", () => {
  it.each(["en", "de"] as const)("%s counts the rules the screening will make", (lang) => {
    const world = ohbox({ newForYou: three() }, { lang });
    world.again({
      bulk: {
        run: () => true,
        tag: () => {},
        screenPreview: () => ({ senders: 2, messages: 3, rules: 2 }),
        screen: () => true,
      },
    });
    pick("a: A");
    pick("b: B");
    fireEvent.click(
      within(screen.getByRole("toolbar", { name: lang === "de" ? "Auswahl" : "Selection" })).getByRole(
        "button",
        { name: lang === "de" ? /Einordnen/ : /Screening/ },
      ),
    );
    fireEvent.click(screen.getByRole("menuitem", { name: /News/ }));
    expect(
      screen.getByText(
        lang === "de"
          ? "3 Nachrichten werden verschoben. Es entstehen 2 Regeln."
          : "3 messages move and 2 rules are made.",
      ),
    ).toBeTruthy();
  });

  it("one rule keeps the sentence it had", () => {
    const world = ohbox({ newForYou: three() });
    world.again({
      bulk: {
        run: () => true,
        tag: () => {},
        screenPreview: () => ({ senders: 2, messages: 3, rules: 1 }),
        screen: () => true,
      },
    });
    pick("a: A");
    pick("b: B");
    fireEvent.click(
      within(screen.getByRole("toolbar", { name: "Selection" })).getByRole("button", { name: /Screening/ }),
    );
    fireEvent.click(screen.getByRole("menuitem", { name: /News/ }));
    expect(screen.getByText("3 messages move and a rule is made.")).toBeTruthy();
  });
});

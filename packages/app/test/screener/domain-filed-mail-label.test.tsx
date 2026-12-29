/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { modelOf, mountPlace, sender, type Asked } from "./screener-world.js";

/**
 * THE DOMAIN CARD'S EXISTING-MAIL SWITCH: at whole-domain scope it says the switch also reaches mail
 * already filed elsewhere — its own words, in both languages, as its visible label and its name. Back at
 * this-address scope the general label returns; the switch's value survives a scope change and a decision
 * still carries the domain scope with the off choice.
 */

let asked: Asked;
beforeEach(() => {
  asked = { flushes: 0 };
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
});
afterEach(cleanup);

const CEDAR = sender("cedar", "Cedar Post");
const BASIL = sender("basil", "Basil Post");
const QUEUE = [CEDAR, BASIL];
const card = (lang: "en" | "de" = "en") =>
  screen.getByRole("dialog", {
    name: lang === "de" ? "Einordnung dieses Absenders ändern" : "Change this sender's screening",
  });
const press = (key: string) =>
  act(() => {
    fireEvent.keyDown(document.body, { key });
  });
const atDomain = (lang: "en" | "de" = "en") =>
  fireEvent.click(within(card(lang)).getByRole("radio", { name: /cedar\.example/ }));
const hereAlone = () => fireEvent.click(within(card()).getByRole("radio", { name: /This address/ }));
const offSwitch = () => fireEvent.click(screen.getByRole("switch", { name: "Also move filed mail" }));
const isOff = (name: string) => screen.getByRole("switch", { name }).getAttribute("aria-checked") === "false";

describe("the domain card's filed-mail switch", () => {
  it("at the whole domain the switch is named for filed mail, in English", () => {
    mountPlace(modelOf(asked, { waiting: QUEUE, waitingCount: 2 }));
    press("s");
    atDomain();
    expect(screen.getByRole("switch", { name: "Also move filed mail" }).getAttribute("aria-checked")).toBe(
      "true",
    );
    expect(within(card()).getByText("Also move filed mail")).toBeTruthy();
    expect(within(card()).queryByText("Move mail already here")).toBeNull();
  });

  it("at the whole domain the switch is named for filed mail, in German", () => {
    mountPlace(modelOf(asked, { waiting: QUEUE, waitingCount: 2 }), { lang: "de" });
    press("s");
    atDomain("de");
    expect(
      screen.getByRole("switch", { name: "Auch abgelegte Mails verschieben" }).getAttribute("aria-checked"),
    ).toBe("true");
    expect(within(card("de")).getByText("Auch abgelegte Mails verschieben")).toBeTruthy();
    expect(within(card("de")).queryByText("Vorhandene Nachrichten verschieben")).toBeNull();
  });

  it("back at this address the general label returns with the switch still off, and the domain again brings its label", () => {
    mountPlace(modelOf(asked, { waiting: QUEUE, waitingCount: 2 }));
    press("s");
    atDomain();
    offSwitch();
    expect(isOff("Also move filed mail")).toBe(true);
    hereAlone();
    expect(isOff("Move mail already here")).toBe(true);
    expect(within(card()).getByText("Move mail already here")).toBeTruthy();
    expect(within(card()).queryByText("Also move filed mail")).toBeNull();
    atDomain();
    expect(isOff("Also move filed mail")).toBe(true);
  });

  it("a place chosen at the domain files it once, with the domain scope and the off choice", () => {
    const calls: Array<{ id: string; dest: string; scope: string; applyRetro: boolean | undefined }> = [];
    mountPlace(
      modelOf(asked, {
        waiting: QUEUE,
        waitingCount: 2,
        decide: (s, dest, opts) =>
          void calls.push({ id: s.id, dest, scope: opts.scope, applyRetro: opts.applyRetro }),
      }),
    );
    press("s");
    atDomain();
    offSwitch();
    expect(isOff("Also move filed mail")).toBe(true);
    fireEvent.click(within(card()).getByRole("radio", { name: "News" }));
    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({ id: "cedar", dest: "reads", scope: "domain", applyRetro: undefined });
  });
});

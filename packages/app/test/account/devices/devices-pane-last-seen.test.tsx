/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { createTranslator } from "use-intl/core";
import { afterEach, describe, expect, it } from "vitest";
import type { FactorSlot } from "../../../src/account/contract.js";
import { DevicesPane } from "../../../src/account/devices/DevicesPane.js";
import { devicesStates } from "../../../src/account/devices/states.js";
import { fillOver, TextProvider, type Messages } from "../../../src/text/index.js";
import accountDe from "../../../messages/account.de.json" with { type: "json" };
import accountEn from "../../../messages/account.en.json" with { type: "json" };
import ownDe from "../../../messages/account-devices.de.json" with { type: "json" };
import ownEn from "../../../messages/account-devices.en.json" with { type: "json" };
import { CODE, LAPTOP, PHONE, plain, THIS } from "./fake-door.js";

afterEach(cleanup);

type Lang = "en" | "de";
const EN: Messages = { ...accountEn, ...ownEn };
const WORDS: Readonly<Record<Lang, Messages>> = { en: EN, de: fillOver(EN, { ...accountDe, ...ownDe }) };
type Values = Record<string, string | number>;
/** A sentence by its key, as a reader of that language says it. */
function said(namespace: string, key: string, values: Values = {}, lang: Lang = "en"): string {
  const t = createTranslator({
    locale: lang,
    messages: WORDS[lang] as Parameters<typeof createTranslator>[0]["messages"],
    namespace: namespace as never,
    timeZone: "Europe/Zurich",
    onError: () => {},
    getMessageFallback: () => "",
  }) as unknown as (key: string, values: Values) => string;
  const text = t(key, values);
  if (text === "") throw new Error(`no sentence ${namespace}.${key} in ${lang}`);
  return text;
}
const dev = (key: string, values?: Values, lang?: Lang) => said("devices", key, values, lang);

const SESSIONS = [THIS, PHONE, LAPTOP, plain(3), plain(2)];
const STATES = devicesStates({ sessions: SESSIONS, code: CODE, link: "", failed: "" });
const noFactor: FactorSlot = () => null;
const row = (name: string) => screen.getByRole("group", { name });
const description = (name: string) =>
  document.getElementById(row(name).getAttribute("aria-describedby") ?? "")?.textContent ?? "";

describe("a signed-in row says when it last used the account", () => {
  it("a paired row says the day last seen beside its kind, in the reader's language", () => {
    render(
      <TextProvider locale="en" messages={WORDS.en} timeZone="Europe/Zurich">
        <DevicesPane model={STATES.rest.model} factor={noFactor} />
      </TextProvider>,
    );
    expect(description("Mila's phone")).toContain(`The last activity was on ${PHONE.seen}.`);
    expect(description(dev("mintedName", { kind: dev("kindLinux") }))).toContain(
      `The last activity was on ${LAPTOP.seen}.`,
    );
    cleanup();
    render(
      <TextProvider locale="de" messages={WORDS.de} timeZone="Europe/Zurich">
        <DevicesPane model={STATES.rest.model} factor={noFactor} />
      </TextProvider>,
    );
    expect(description("Mila's phone")).toContain(`Die letzte Aktivität war am ${PHONE.seen}.`);
  });

  it("the line of the other web sessions says its last day too", () => {
    render(
      <TextProvider locale="en" messages={WORDS.en} timeZone="Europe/Zurich">
        <DevicesPane model={STATES.rest.model} factor={noFactor} />
      </TextProvider>,
    );
    const group = dev("webGroup", { count: 2 });
    expect(description(group)).toContain(`The last activity was on ${plain(3).seen}.`);
    cleanup();
    render(
      <TextProvider locale="de" messages={WORDS.de} timeZone="Europe/Zurich">
        <DevicesPane model={STATES.rest.model} factor={noFactor} />
      </TextProvider>,
    );
    expect(description(dev("webGroup", { count: 2 }, "de"))).toContain(
      `Die letzte Aktivität war am ${plain(3).seen}.`,
    );
  });

  it("on the phone, where the kind sits in the description, the last day rides with it", () => {
    render(
      <TextProvider locale="en" messages={WORDS.en} timeZone="Europe/Zurich">
        <DevicesPane model={STATES.rest.model} factor={noFactor} phone />
      </TextProvider>,
    );
    expect(description("Mila's phone")).toContain(`The last activity was on ${PHONE.seen}.`);
  });

  it("this browser's own row is not asked about a day: it is here now", () => {
    render(
      <TextProvider locale="en" messages={WORDS.en} timeZone="Europe/Zurich">
        <DevicesPane model={STATES.rest.model} factor={noFactor} />
      </TextProvider>,
    );
    expect(description(dev("kindWeb")).includes(`The last activity was on ${THIS.seen}.`)).toBe(false);
  });
});

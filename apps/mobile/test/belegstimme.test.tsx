/** @vitest-environment jsdom */
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { useLocale } from "@ohmail/app/text";
import { placeLabel, stampOver } from "@ohmail/app-logic/text/format";
import { activeFormatZone } from "@ohmail/app-logic/text";
import sharedDe from "../../../packages/app/messages/shared.de.json" with { type: "json" };
import sharedEn from "../../../packages/app/messages/shared.en.json" with { type: "json" };
import type { PageCatalogue } from "../web/src/page-catalogue";
import { PhoneLanguage, usePhoneLanguage, type PhoneLanguageDoor } from "../web/src/phone-language";

type Language = ReturnType<typeof usePhoneLanguage>;

let captured: Language = null;
let originalLang: string | null;
let place: string;
let stamp: string;

function Reader() {
  useLocale();
  captured = usePhoneLanguage();
  place = placeLabel("ohmail/Receipts");
  stamp = stampOver(new Date("2026-12-28T12:00Z"))("2026-12-25T10:00Z");
  return null;
}

function mountGermanStart() {
  const held = { de: sharedDe, en: sharedEn };
  const catalogue: PageCatalogue = {
    locale: "de",
    messages: { ...sharedDe },
    load: async (next) => ({ ...held[next] }),
  };
  const door: PhoneLanguageDoor = { choice: "de", set: async (next) => (next === "en" ? "en" : "de") };
  render(
    <PhoneLanguage door={door} catalogue={catalogue} timeZone="Europe/Zurich">
      <Reader />
    </PhoneLanguage>,
  );
}

beforeEach(() => {
  originalLang = document.documentElement.getAttribute("lang");
  document.documentElement.lang = "en";
  captured = null;
});

afterEach(() => {
  cleanup();
  if (originalLang === null) document.documentElement.removeAttribute("lang");
  else document.documentElement.setAttribute("lang", originalLang);
});

it("formats places and letter times in the German phone language", () => {
  mountGermanStart();
  expect(place).toContain("Belege");
  expect(stamp).toContain("Fr");
  expect(stamp).toContain("11:00");
  expect(activeFormatZone()).toBe("Europe/Zurich");
});

it("follows a chosen language and System back to German, and rests after unmount", async () => {
  mountGermanStart();
  await act(async () => { await captured!.set("en"); });
  expect(place).toContain("Receipts");
  expect(stamp).toContain("Fri");
  await act(async () => { await captured!.set("system"); });
  expect(place).toContain("Belege");
  expect(stamp).toContain("Fr");
  cleanup();
  expect(placeLabel("ohmail/Receipts")).toBe("Receipts");
});
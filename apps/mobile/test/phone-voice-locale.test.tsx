/** @vitest-environment jsdom */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { useLocale } from "@ohmail/app/text";
import type { PageCatalogue } from "../web/src/page-catalogue";
import { PhoneLanguage, usePhoneLanguage, type PhoneLanguageDoor } from "../web/src/phone-language";

type Language = ReturnType<typeof usePhoneLanguage>;

let captured: Language = null;
let originalLang: string | null;

function Reader() {
  const locale = useLocale();
  captured = usePhoneLanguage();
  return <p>{locale}</p>;
}

function mountGermanStart() {
  const catalogue: PageCatalogue = { locale: "de", messages: {}, load: async () => ({}) };
  const door: PhoneLanguageDoor = { choice: "de", set: async (next) => (next === "en" ? "en" : "de") };
  render(
    <PhoneLanguage door={door} catalogue={catalogue} timeZone="UTC">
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

it("speaks the German startup to screen readers, not the initial English root", () => {
  mountGermanStart();
  expect(screen.getByText("de")).toBeDefined();
  expect(document.documentElement.lang).toBe("de");
});

it("follows a chosen language and System back to German", async () => {
  mountGermanStart();
  await act(async () => { await captured!.set("en"); });
  expect(screen.getByText("en")).toBeDefined();
  expect(document.documentElement.lang).toBe("en");
  await act(async () => { await captured!.set("system"); });
  expect(screen.getByText("de")).toBeDefined();
  expect(document.documentElement.lang).toBe("de");
});
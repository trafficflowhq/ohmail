import { expect, it } from "vitest";
import type { Messages } from "@ohmail/app/text";
import { openCatalogue } from "../web/src/page-catalogue";
import enPhone from "../../../packages/app/messages/phone.en.json";
import dePhone from "../../../packages/app/messages/phone.de.json";

const merge: { en: Messages; de: Messages } = {
  en: { ...enPhone },
  de: { ...dePhone },
};

function branch(messages: Messages | undefined, name: string): Messages {
  const value = messages?.[name];
  return typeof value === "object" && value !== null ? value : {};
}

function leaf(source: Messages, key: string): string {
  const value = source[key];
  return typeof value === "string" ? value : "";
}

const read = async (locale: "en" | "de") => merge[locale];

it("names the iPad in the companion failure line, in English and German", async () => {
  const page = await openCatalogue(read, "en", true);
  expect(leaf(branch(branch(page?.messages, "phoneSettings"), "companion"), "failed")).toBe(
    "This iPad could not open the app.",
  );
  const german = await page?.load("de");
  expect(leaf(branch(branch(german, "phoneSettings"), "companion"), "failed")).toBe(
    "Dieses iPad konnte die App nicht öffnen.",
  );
});

it("keeps the phone noun in the companion failure line without the pad flag", async () => {
  const plain = await openCatalogue(read, "en", false);
  expect(leaf(branch(branch(plain?.messages, "phoneSettings"), "companion"), "failed")).toBe(
    "This phone could not open the app.",
  );
});
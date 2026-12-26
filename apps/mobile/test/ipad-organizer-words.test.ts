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

it("names the iPad in the organizing settings title, note and stop question", async () => {
  const page = await openCatalogue(read, "en", true);
  const thisPhone = branch(branch(page?.messages, "phoneSettings"), "thisPhone");
  expect(leaf(thisPhone, "title")).toBe("This iPad");
  expect(leaf(branch(thisPhone, "note"), "ios")).toBe(
    "This iPad organizes mail only while the app is open.",
  );
  expect(leaf(branch(thisPhone, "stopAsk"), "what")).toBe(
    "This iPad will read mail without filing it.",
  );
});

it("names the iPad in German too and keeps the phone noun without the pad flag", async () => {
  const page = await openCatalogue(read, "en", true);
  const german = await page?.load("de");
  const thisPhone = branch(branch(german, "phoneSettings"), "thisPhone");
  expect(leaf(thisPhone, "title")).toBe("Dieses iPad");
  expect(leaf(branch(thisPhone, "note"), "ios")).toBe(
    "Dieses iPad organisiert Mails nur bei geöffneter App.",
  );
  expect(leaf(branch(thisPhone, "stopAsk"), "what")).toBe(
    "Dieses iPad liest Mails weiter, ohne sie einzusortieren.",
  );

  const plain = await openCatalogue(read, "en", false);
  expect(leaf(branch(branch(plain?.messages, "phoneSettings"), "thisPhone"), "title")).toBe(
    "This phone",
  );
});
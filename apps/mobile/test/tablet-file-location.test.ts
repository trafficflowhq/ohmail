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

it("names the iPad in the About heading and both diagnostic file messages", async () => {
  const page = await openCatalogue(read, "en", true);
  const settings = branch(page?.messages, "phoneSettings");
  expect(leaf(branch(settings, "onThisPhone"), "title")).toBe("On this iPad");
  expect(leaf(branch(settings, "diagnostics"), "written")).toBe("Saved {file} on this iPad.");
  expect(leaf(branch(settings, "diagnostics"), "shareFailed")).toBe(
    "The file stayed on this iPad because sharing failed.",
  );
});

it("names the iPad in German too", async () => {
  const page = await openCatalogue(read, "en", true);
  const german = await page?.load("de");
  const settings = branch(german, "phoneSettings");
  expect(leaf(branch(settings, "onThisPhone"), "title")).toBe("Auf diesem iPad");
  expect(leaf(branch(settings, "diagnostics"), "written")).toBe(
    "Die Datei {file} liegt auf diesem iPad.",
  );
  expect(leaf(branch(settings, "diagnostics"), "shareFailed")).toBe(
    "Die Datei blieb auf diesem iPad, weil das Teilen fehlschlug.",
  );
});

it("keeps the phone wording without the pad flag", async () => {
  const plain = await openCatalogue(read, "en", false);
  const settings = branch(plain?.messages, "phoneSettings");
  expect(leaf(branch(settings, "diagnostics"), "written")).toBe("Saved {file} on this phone.");
});
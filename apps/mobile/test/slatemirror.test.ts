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

const read = async (locale: "en" | "de") => merge[locale];

it("names the iPad in the mail copy line and the server list, English and German", async () => {
  const page = await openCatalogue(read, "en", true);
  const door = branch(page?.messages, "phoneDoor");
  expect(branch(door, "paired")["line"]).toBe("Opening the copy of your mail on this iPad.");
  expect(branch(page?.messages, "servers")["openingLine"]).toBe("Opening the copy on this iPad");
  const german = await page?.load("de");
  const deDoor = branch(german, "phoneDoor");
  expect(branch(deDoor, "paired")["line"]).toBe("Die Kopie deiner Mails auf diesem iPad wird geöffnet.");
  expect(branch(branch(deDoor, "terms"), "while")["ios"]).toBe(
    "Dieses iPad organisiert Mails nur bei geöffneter App.",
  );
});

it("keeps the phone noun without the pad flag", async () => {
  const plain = await openCatalogue(read, "en", false);
  const door = branch(plain?.messages, "phoneDoor");
  expect(branch(door, "paired")["line"]).toBe("Opening the copy of your mail on this phone.");
  const german = await openCatalogue(read, "de", false);
  expect(branch(branch(german?.messages, "phoneDoor"), "paired")["line"]).toBe(
    "Die Kopie deiner Mails auf diesem Handy wird geöffnet.",
  );
});
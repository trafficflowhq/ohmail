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

it("names the iPad in the server list with the pad flag, English and German", async () => {
  const page = await openCatalogue(read, "en", true);
  const servers = branch(page?.messages, "servers");
  expect(servers["ownName"]).toBe("ohmail on an iPad");
  expect(branch(servers, "kind")["own"]).toBe("This iPad");
  expect(servers["openingLine"]).toBe("Opening the copy on this iPad");
  const german = await page?.load("de");
  const deServers = branch(german, "servers");
  expect(deServers["ownName"]).toBe("ohmail auf einem iPad");
  expect(branch(deServers, "kind")["own"]).toBe("Dieses iPad");
  expect(deServers["openingLine"]).toBe("Die Kopie auf diesem iPad wird geöffnet");
});

it("keeps the phone noun in the server list without the pad flag", async () => {
  const plain = await openCatalogue(read, "en", false);
  expect(branch(plain?.messages, "servers")["ownName"]).toBe("ohmail on a phone");
  const german = await openCatalogue(read, "de", false);
  expect(branch(german?.messages, "servers")["ownName"]).toBe("ohmail auf einem Handy");
});
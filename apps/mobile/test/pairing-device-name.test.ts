import { expect, it } from "vitest";
import { PAIRING_DEVICE_NAMES } from "../src/copy.en";
import { isPadDevice, setPadDevice } from "../src/i18n/device";
import { openCatalogue } from "../web/src/page-catalogue";
import english from "../../../packages/app/messages/account-devices.en.json";
import german from "../../../packages/app/messages/account-devices.de.json";

it("names the iPad in the browser approval and the signed-in device list", () => {
  const previous = isPadDevice();
  try {
    setPadDevice(false);
    expect(PAIRING_DEVICE_NAMES["mobile-ios"]).toBe("iPhone");
    setPadDevice(true);
    expect(PAIRING_DEVICE_NAMES["mobile-ios"]).toBe("iPad");
  } finally {
    setPadDevice(previous);
  }
});

it("names the current iPad in Devices after a language change", async () => {
  const page = await openCatalogue(async (locale) => locale === "de" ? german : english, "en", true);
  expect(page?.messages.accountDevices).toMatchObject({ thisPhone: "This iPad" });
  expect((await page?.load("de"))?.accountDevices).toMatchObject({ thisPhone: "Dieses iPad" });
  expect(english.accountDevices.thisPhone).toBe("This phone");
});

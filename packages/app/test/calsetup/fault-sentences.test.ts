/**
 * EACH FAULT'S SENTENCE IS IN BOTH CATALOGUES, and an iCloud refusal names both sign-in details.
 */
import { describe, expect, it } from "vitest";
import { CONNECT_FAULT_KEYS } from "@ohmail/app-logic/calendar/setup";
import { setupFaultKeyOf } from "../../src/calsetup/setup-fault.js";
import calsetupDe from "../../messages/calsetup.de.json" with { type: "json" };
import calsetupEn from "../../messages/calsetup.en.json" with { type: "json" };

type Tree = { readonly [key: string]: string | Tree };
function said(tree: Tree, key: string): string | undefined {
  let at: string | Tree | undefined = tree;
  for (const part of key.split(".")) at = typeof at === "object" ? at[part] : undefined;
  return typeof at === "string" ? at : undefined;
}

describe("the setup's fault sentences in the catalogues", () => {
  it("finds each key in English and in German", () => {
    for (const key of new Set(Object.values(CONNECT_FAULT_KEYS))) {
      expect(said(calsetupEn.calsetup as Tree, key), `en ${key}`).toBeTruthy();
      expect(said(calsetupDe.calsetup as Tree, key), `de ${key}`).toBeTruthy();
    }
  });

  it("says a host refused while connecting as an address calendars are not read from, and nothing it would try again", () => {
    expect(setupFaultKeyOf("host_changed", "caldav")).toBe("fault.addressRefused");
    expect(setupFaultKeyOf("host_changed", "icloud")).toBe("fault.addressRefused");
  });

  it("names the Apple Account email and where to create its app-specific password", () => {
    expect(said(calsetupEn.calsetup as Tree, CONNECT_FAULT_KEYS.sign_in_refused)).toMatch(
      /Apple Account email address at appleid\.apple\.com.*app-specific password created there/,
    );
    expect(said(calsetupDe.calsetup as Tree, CONNECT_FAULT_KEYS.sign_in_refused)).toMatch(
      /E-Mail-Adresse deines Apple Accounts auf appleid\.apple\.com.*app-spezifisches Passwort, das du dort/,
    );
  });
  it.each([
    [
      "fault.signInRefusedCaldav",
      /username and password.*server address/,
      /Benutzernamen und das Passwort.*Serveradresse/,
    ],
    [
      "fault.signInRefusedIcs",
      /asks for a sign-in.*address that opens without one/,
      /verlangt eine Anmeldung.*Adresse, die sich ohne öffnen lässt/,
    ],
    [
      "fault.hostMoved",
      /moved its calendars.*tried again by itself/,
      /Kalender an eine andere Adresse verlegt.*von selbst erneut/,
    ],
  ])("gives %s its own guidance in both languages", (key, en, de) => {
    expect(said(calsetupEn.calsetup as Tree, key)).toMatch(en);
    expect(said(calsetupDe.calsetup as Tree, key)).toMatch(de);
  });
});

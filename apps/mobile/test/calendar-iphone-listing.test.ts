import { describe, expect, it } from "vitest";
import { updateVerbs } from "../src/net/update-verbs";

/**
 * THE CALENDAR APP'S UPDATE CARD ON IPHONE LEADS TO ITS OWN APP STORE LISTING, not the mail app's.
 */
const OWN = { origin: "https://mail.example.test", flavor: "selfhost" };
const OHCAL = { app: "ohcal" as const };

describe("the calendar app's update card on iOS", () => {
  it("an iOS store build of the calendar goes to its own App Store listing, then the browser", () => {
    const v = updateVerbs({ os: "ios", distribution: "store", server: OWN, ...OHCAL });
    expect(v.map((x) => x.id)).toEqual(["store", "browser"]);
    expect(v[0]!.url).toBe("https://apps.apple.com/app/id6839193574");
    expect(v[1]!.url).toBe("https://mail.example.test");
  });

  it("omitting the app defaults to the mail listing; an empty id withholds the verb", () => {
    const defaultMail = updateVerbs({ os: "ios", distribution: "store", server: OWN });
    expect(defaultMail[0]!.url).toContain("id6810824816");

    const withEmptyId = updateVerbs({ os: "ios", distribution: "store", server: OWN, appStoreId: "", ...OHCAL });
    expect(withEmptyId.map((x) => x.id)).toEqual(["browser"]);
  });
});
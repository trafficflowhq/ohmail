import { describe, expect, it } from "vitest";
import { DOWNLOAD_PAGE, PLAY_PACKAGE, updateVerbs } from "../src/net/update-verbs";
import { VARIANTS } from "../src/variant";

/**
 * THE CALENDAR APP'S UPDATE LEADS TO ITS OWN PLAY LISTING, not the mail app's: the installed package of the
 * ohcal release is app.ohcal, so an update card of that build must name that listing and nothing else.
 */
const OWN = { origin: "https://mail.example.test", flavor: "selfhost" };
/** The calendar app's identity, spread in so the call type-checks before the helper knows the field. */
const OHCAL = { app: "ohcal" as const };
const MAIL = { app: "ohmail" as const };

describe("the calendar app's update card", () => {
  it("an Android store build of the calendar goes to its own Play listing, then the browser", () => {
    expect(VARIANTS.ohcal.id).toBe("app.ohcal");
    const v = updateVerbs({ os: "android", distribution: "store", server: OWN, ...OHCAL });
    expect(v.map((x) => x.id)).toEqual(["store", "browser"]);
    expect(v[0]!.url).toBe("https://play.google.com/store/apps/details?id=app.ohcal");
    expect(v[1]!.url).toBe("https://mail.example.test");
  });

  it("the mail app keeps its own Play link, and a sideloaded calendar build never sees a store", () => {
    const mail = updateVerbs({ os: "android", distribution: "store", server: OWN, ...MAIL });
    expect(mail[0]!.url).toBe(`https://play.google.com/store/apps/details?id=${PLAY_PACKAGE}`);
    const side = updateVerbs({ os: "android", distribution: "sideload", server: OWN, ...OHCAL });
    expect(side.map((x) => x.id)).toEqual(["download", "browser"]);
    expect(side[0]!.url).toBe(DOWNLOAD_PAGE);
  });
});
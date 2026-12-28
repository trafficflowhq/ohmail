/**
 * The capital-Q weight: a browser may spell `q=` as `Q=`; the header reader must see it too, not
 * treat the entry as weight-less (defaulting to full priority above the genuinely best offer).
 */
import { describe, expect, it } from "vitest";
import { localeFromAcceptLanguageHeader } from "../app/shell/locale";

describe("the Accept-Language weight reader reads Q= as well as q=", () => {
  it("a capital Q entry loses to the one with the higher weight", () => {
    expect(localeFromAcceptLanguageHeader("de-CH;Q=0, en;q=0.8")).toBe("en");
    expect(localeFromAcceptLanguageHeader("en; Q=0.2, de-DE;q=0.9")).toBe("de");
  });

  it("two equal weights still resolve in the header's order", () => {
    expect(localeFromAcceptLanguageHeader("de;q=0.8,en;q=0.8")).toBe("de");
  });
});
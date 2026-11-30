import { describe, expect, it } from "vitest";
import de from "../messages/de.json" with { type: "json" };
import en from "../messages/en.json" with { type: "json" };

describe("signature organizer recovery copy", () => {
  it("names the setup action when no organizer can save a signature", () => {
    expect(en.ohbox.whyRefused.nobody).toContain("Run setup");
    expect(de.ohbox.whyRefused.nobody).toContain("Einrichtung");
    expect(en.desktopDoor.mailboxWhyReadsNobody).toContain("Run setup");
    expect(de.desktopDoor.mailboxWhyReadsNobody).toContain("Einrichtung");
  });
});

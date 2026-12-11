import { describe, expect, it } from "vitest";
import address from "../messages/address.de.json";
import drafts from "../messages/drafts.de.json";
import event from "../messages/event.de.json";
import eventEn from "../messages/event.en.json";
import frameDe from "../messages/frame.de.json";
import frameEn from "../messages/frame.en.json";
import ohbox from "../messages/ohbox.de.json";
import screenerDe from "../messages/screener.de.json";
import screenerEn from "../messages/screener.en.json";
import search from "../messages/search.de.json";
import settings from "../messages/settings.en.json";
import notifications from "../messages/settings-notifications.de.json";
import writeDe from "../messages/write.de.json";
import writeEn from "../messages/write.en.json";

describe("words used in the app", () => {
  it("asks for a lost draft attachment in the informal voice", () => {
    expect(drafts.drafts.filesNotKeptNote).toContain("one {Die Datei wurde");
  });

  it("confirms an event deletion in a complete sentence in both languages", () => {
    expect(eventEn.event.taken.delete).toBe("The event was deleted.");
    expect(event.event.taken.delete).toBe("Der Termin wurde gelöscht.");
  });

  it("addresses the reader informally and names whose mail is loading", () => {
    expect([JSON.stringify(event), JSON.stringify(address)].join(" ")).not.toMatch(
      /auf Sie|Ihre Mails werden geladen/,
    );
  });

  it("describes the action rather than the press in German", () => {
    expect(JSON.stringify([event, screenerDe])).not.toMatch(/(?:Dieser|Ein) Druck/);
  });

  it("uses German words for filtering and the spam shelf", () => {
    expect([
      ohbox.ohbox.bar.screen,
      screenerDe.screener.quarantineShelf,
      search.palette.screenerSpam,
    ]).not.toEqual(expect.arrayContaining(["Screening"]));
    expect(screenerDe.screener.quarantineShelf).toBe("Im Spam-Ordner von ohmail");
    expect(search.palette.screenerSpam).toBe("Spam im Screener");
  });

  it("gives a reload action and only describes the delivery delay", () => {
    expect(frameEn.appError.body).toBe("Reload the app to try again.");
    expect(JSON.stringify([frameEn, frameDe])).not.toMatch(/Nothing is lost|Nichts geht verloren/);
  });

  it("names where spam is held in plain language in both languages", () => {
    expect(JSON.stringify([screenerEn, screenerDe])).not.toContain("ohmail/Quarantine");
  });

  it("describes the current Screener controls in About", () => {
    expect(JSON.stringify(settings)).not.toContain("✓ half");
  });

  it("uses the branded dot directly after the picture quality sentence", () => {
    for (const copy of [writeDe, writeEn]) {
      expect(copy.write.files.quality).not.toMatch(/\.$/);
    }
  });

  it("keeps the narrow German controls short", () => {
    expect(screenerDe.screener.junkSweepAction).toBe("In Spam verschieben");
    expect(JSON.stringify(writeDe)).not.toContain("Zitierte Nachrichten ausblenden");
    expect(JSON.stringify(notifications)).toContain("Antwort auf Einladung");
  });

  it("names earlier mail", () => {
    expect(ohbox.ohbox.previouslySeen).toBe("Früher");
  });
});

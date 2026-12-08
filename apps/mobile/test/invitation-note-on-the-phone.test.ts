/**
 * A MEETING INVITATION THE PHONE CANNOT SHOW SAYS SO (reported 2026-10-19). An OWA stub in the
 * full body text names the setting and links only to core's rebuilt options page; the stored-header
 * fact, carried off the wire, says the generic line. The generic sentence is the web reader's word
 * for word; the stub's name no provider; the German addresses the reader as du.
 */
import type { EngineMessage } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MemoryMirrorStore, OhmailEngine, type SyncChange } from "@ohmail/client-engine";
import { withoutComments } from "../../../scripts/lib/source-scan.mjs";
import {
  OWA_ORDINARY as ORDINARY, OWA_SETTING_HREF as HREF, OWA_STUB as STUB, OWA_STUB_ONPREM as ONPREM,
} from "../../../packages/core/test/fixtures/owa-invitation-stub";
import { Copy, DECKS } from "../src/copy";
import { EN as en } from "../src/copy.en";
import { DE as de } from "../src/copy.de";

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** The row as `liveMessage` attaches it: the state layer reads the body, the note reads the row. */

describe("the phone's invitation note", () => {






  it("the stub line claims nothing about who delivered it: anyone can send a stub", () => {
    expect(DECKS.en.invitationOwaLink).not.toMatch(/mail server/i);
    expect(DECKS.de.invitationOwaLink).not.toMatch(/mailserver/i);
  });
});


describe("the reader draws it, and the copy is the web's", () => {

  it("the generic sentence is the web reader's; the stub's name the setting; the German says du", () => {
    const web = (locale: string): Record<string, string> => (JSON.parse(fs.readFileSync(
      path.join(HERE, "../../webapp/messages", `${locale}.json`), "utf8",
    )) as { body: Record<string, string> }).body;
    expect(en.invitationWithoutEvent).toBe(web("en").invitationWithoutEvent);
    expect(de.invitationWithoutEvent).toBe(web("de").invitationWithoutEvent);
    expect(en.invitationOwaRemedy).toContain("“Send meeting invitations in iCalendar format”");
    expect(de.invitationOwaRemedy).toContain("iCalendar-Format");
    for (const key of ["invitationWithoutEvent", "invitationOwaLink", "invitationOwaRemedy", "invitationOwaOpenSetting"] as const) {
      expect(/\b(Sie|Ihnen|Ihr|Ihre)\b/.test(de[key]), key).toBe(false);
    }
  });
});

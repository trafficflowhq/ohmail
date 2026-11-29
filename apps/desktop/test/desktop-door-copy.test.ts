import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { DEFAULT_LOCALE, fillFrom, setActiveCatalog } from "../../webapp/app/shell/locale";
import { DOOR_COPY, machineWord } from "../src/door-copy.js";
import { bootSentence } from "../src/BootStatus.js";
import { errorSentence } from "../src/GateBoundary.js";
import { afterRequestSentence, stateValue } from "../src/DesktopDefaultMail.js";
import { mailboxRowWhy } from "../src/install-role.js";
import { desktopPaneLabel } from "../src/DesktopSettings.js";

/**
 * ═══ THE STANDALONE WINDOW'S OWN WORDS, HELD AGAINST THE CATALOGUE ════════════════════════
 *
 * The gap this closes: with Language = Deutsch, everything OUTSIDE the shared shell was English.
 * The door chooser a fresh install opens with, the gate's apology, Settings → Desktop and
 * Settings → About, the boot line, the mailto ask — 112 strings the census could see across nine
 * files, plus fifty more inside helper functions no scan of JSX positions could reach. A German
 * install picked its mailbox in English and then went on in German.
 *
 * They are `desktopDoor` in `messages/{en,de}.json` now, read through `door-copy.ts`'s
 * `DOOR_COPY` — `liveCopy`, not `useTranslations`, because half of these sentences are produced
 * by functions that are not components (`bootSentence`, `errorSentence`, `credentialLine`) and
 * the other half render bare in two dozen unit tests with no intl provider above them.
 *
 * ── WHAT THIS FILE IS FOR, AND IT IS NOT A SECOND RENDER TEST ─────────────────────────────
 *
 * `liveCopy`'s resting answer is the English constant in the module. That is what keeps those
 * bare renders deterministic — and it is the thing that can rot: a copy edit made in `en.json`
 * and not in the constant (or the other way round) puts one sentence in the app and a different
 * one in every test that asserts on it, with nothing failing. So, exactly as this repository
 * already does for the reading pane's own non-hook copy tables:
 *
 *   1. the constant's key set is EXACTLY the namespace's, both directions;
 *   2. every plain sentence is byte-identical to `en.json`;
 *   3. with a German catalogue set, the same table answers German — the claim the whole
 *      translation rests on, and the one no render test in this suite exercises.
 *
 * The MISSING half — a key present in English and absent in German — is covered elsewhere and
 * deliberately not repeated here: a census over the whole interface reads every `liveCopy`
 * table's key set out of the source and requires each key in BOTH catalogues, so that gap is
 * red there rather than silently English here.
 */
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (locale: string): Record<string, Record<string, string>> =>
  JSON.parse(fs.readFileSync(path.join(REPO, `apps/webapp/messages/${locale}.json`), "utf8"));

const EN = read("en");
const DE = read("de");
/** What a host sets for German: English filled underneath, exactly as `DesktopLocale` does. */
const GERMAN = fillFrom(EN as never, DE as never) as Record<string, Record<string, string>>;

afterEach(() => {
  // Module state by design (see `locale.ts`), so putting it back is this file's job — otherwise
  // the next test file in the same worker inherits German.
  setActiveCatalog(DEFAULT_LOCALE, null);
});

describe("the desktop window's copy table and the catalogue say the same thing", () => {
  it("covers exactly the desktopDoor namespace", () => {
    const catalogue = EN.desktopDoor;
    expect(catalogue, "en.json has no desktopDoor namespace").toBeDefined();
    expect(Object.keys(DOOR_COPY).sort()).toEqual(Object.keys(catalogue!).sort());
    // Not vacuous: this is the whole standalone window, not a corner of it.
    expect(Object.keys(catalogue!).length).toBeGreaterThan(140);
  });

  it("the plain sentences are byte-identical to en.json", () => {
    const drift: string[] = [];
    for (const [key, value] of Object.entries(DOOR_COPY)) {
      // Interpolated entries are functions; their ICU message is asserted by rendering, below.
      if (typeof value !== "string") continue;
      if (EN.desktopDoor![key] !== value) {
        drift.push(`desktopDoor.${key}: catalogue "${EN.desktopDoor![key]}" vs constant "${value}"`);
      }
    }
    expect(drift, `the fallback and the catalogue have drifted:\n  ${drift.join("\n  ")}`).toEqual([]);
  });

  it("German is a full translation — no key falls through to the English sentence", () => {
    const untranslated = Object.entries(EN.desktopDoor!)
      .filter(([key, value]) => {
        const german = DE.desktopDoor![key];
        if (typeof german !== "string" || german === "") return true;
        return german === value;
      })
      .map(([key]) => key);
    /* SIX keys are DELIBERATELY identical, and each is a name or a shape rather than a sentence:
       two platform words that are proper nouns, the product's own name, the pane's label, and TWO
       URL examples — a self-hosted address and a pairing link. Translating an example URL would
       make it stop matching the thing it is an example of. Everything else being different is
       what makes this case worth running: a namespace copy-pasted from English into de.json would
       light up every row. */
    expect(untranslated.sort()).toEqual(
      [
        "doorCloudName", "machineMac", "machinePc", "paneLabel",
        "serverOriginPlaceholder", "hostLinkPlaceholder",
      ].sort(),
    );
  });
});

describe("with a German catalogue set, the standalone window answers German", () => {
  it("tells an expired companion how to sign in from the main window in German", () => {
    setActiveCatalog("de", GERMAN as never);
    expect(DOOR_COPY.gateWindowSessionGone)
      .toBe("Die Sitzung dieses Fensters ist beendet. Melde dich im Hauptfenster wieder an.");
    expect(DOOR_COPY.signIn).toBe("Anmelden");
  });

  it("the door chooser, the gate and Settings → About", () => {
    setActiveCatalog("de", GERMAN as never);
    expect(DOOR_COPY.chooserTitle).toBe("Welches Postfach ist das?");
    expect(DOOR_COPY.gateCannotOpen).toBe("ohmail kann dein Postfach nicht öffnen");
    expect(DOOR_COPY.aboutLicence).toBe("Lizenz");
    expect(DOOR_COPY.installSignOutConfirm).toBe("Von diesem Postfach abmelden?");
  });

  it("the interpolated sentences render their values, in German", () => {
    setActiveCatalog("de", GERMAN as never);
    expect(DOOR_COPY.doorLocalName("Mac")).toBe("Auf diesem Mac");
    expect(DOOR_COPY.serverReached("ohmail.example.com", "anna@example.com"))
      .toBe("ohmail.example.com erreicht. Anmeldung als anna@example.com.");
    /* THE APOSTROPHE CASE. `this install's key` and `the app's data` put ASCII apostrophes in a
       run of literal text, which is where ICU's quoting rule bites if it bites at all — the run
       must come back literal. Rendered, not reasoned about. */
    expect(DOOR_COPY.credReadyWhy("Mac"))
      .toBe("Mit dem Schlüssel dieser Installation versiegelt — er liegt im Schlüsselbund dieses "
        + "Mac und in einer Datei neben den Daten der App — und es funktioniert.");
    expect(DOOR_COPY.engineNoKey("PC")).toBe("Der Schlüsselspeicher dieses PC hat nicht geantwortet");
    expect(DOOR_COPY.changesWaiting(1, "anna@example.com", "Mac")).toBe(
      "Eine Änderung für anna@example.com wartet auf diesem Mac. Sie wird gesendet, sobald sich anna@example.com hier wieder anmeldet.",
    );
    expect(DOOR_COPY.changesWaiting(3, "kestrel", "PC")).toBe(
      "3 Änderungen für kestrel warten auf diesem PC. Sie werden gesendet, sobald sich kestrel hier wieder anmeldet.",
    );
    expect(DOOR_COPY.errorRefused("503")).toBe("Die Anfrage wurde abgelehnt (503).");
    // A revoke takes this computer's copy, and both doors' cards say so.
    expect(DOOR_COPY.cloudLeadRevoked("Mac")).toBe(
      "Dieser Mac wurde abgemeldet, von einem anderen Gerät aus oder nach einer Sicherheitsprüfung. Die Kopie deiner Mails hier wurde entfernt.",
    );
    expect(DOOR_COPY.gateUnpairedRemoved("PC", "kestrel")).toBe(
      "Dieser PC ist nicht mehr mit kestrel gekoppelt. Kopple ihn dort über Einstellungen → Geräte neu oder richte diesen PC eigenständig ein. Die Kopie deiner Mails hier wurde entfernt.",
    );
    /* TWO VALUES, and the order is the FORMATTER's — a German sentence free to reorder them is
       exactly what the `params` list defends, so both numbers are asserted in their own holes. */
    expect(DOOR_COPY.bootMigratingOf(3, 12))
      .toBe("Dein lokaler Mail-Speicher wird aktualisiert… (3 von 12)");
  });

  it("the waiting-changes sentence: en.json's plural renders what the constant says", () => {
    const constant = [DOOR_COPY.changesWaiting(1, "anna@example.com", "Mac"), DOOR_COPY.changesWaiting(3, "kestrel", "PC")];
    setActiveCatalog("en", EN as never);
    expect([DOOR_COPY.changesWaiting(1, "anna@example.com", "Mac"), DOOR_COPY.changesWaiting(3, "kestrel", "PC")])
      .toEqual(constant);
  });

  it("the same ICU messages render in English when no catalogue is set", () => {
    expect(DOOR_COPY.bootMigratingOf(3, 12)).toBe("Updating your local mail store… (3 of 12)");
    expect(DOOR_COPY.doorLocalName("PC")).toBe("On this PC");
    expect(DOOR_COPY.changesWaiting(1, "anna@example.com", "Mac"))
      .toBe("One change for anna@example.com waiting on this Mac. Sent when anna@example.com signs in again here.");
    expect(DOOR_COPY.changesWaiting(3, "kestrel", "PC"))
      .toBe("3 changes for kestrel waiting on this PC. Sent when kestrel signs in again here.");
    expect(DOOR_COPY.credReadyWhy("Mac")).toBe(
      "Sealed under this install's key — kept in this Mac's keychain and mirrored to a file "
      + "beside the app's data — and working.",
    );
  });

  /**
   * ═══ THE TWO SENTENCES ABOUT WHERE A PASSWORD AND A KEY GO ═══════════════════════════════
   *
   * These are claims, so they are pinned, so rewording one is rewording this case and having to
   * re-derive it against the code. Both were shipped false in one half and were narrowed to the
   * half that is measured true (2026-09-15):
   *
   *  · "Your password never passes through the app's window" was false of the window it is typed
   *    into: the local door's form is in this window and `enterLocalDoor` sends the password from
   *    here down the bridge. What never passes through this window is a HOSTED account's session
   *    — the engine establishes that itself and the shell holds no credential of any kind,
   *    which is why `REQUIRED_CLOUD_VARS` names no token. The two halves that stayed are the
   *    settings file (`refuse_secrets` refuses any payload carrying one) and "never reaches us".
   *  · "a key held in this computer's keychain" omitted the file. `resolve_install_key` asks the
   *    FILE FIRST and returns from it, and a key read from the keystore is mirrored into that
   *    file on the way past — so after the first launch the file is what answers. A sentence
   *    naming only the keychain describes a store the app does not read from.
   *
   * WHAT IS DELIBERATELY NOT CLAIMED: the file's permission. It is created `0600` under `unix`
   * and the Windows build sets no mode, so "only your account can read it" is not true of every
   * build this copy ships in.
   */
  it("the password sentence names the window it is typed into, and the file the key is in", () => {
    expect(DOOR_COPY.installPasswordNote).toBe(
      "Your mailbox password goes from this window straight to the mail engine on this computer, "
      + "which seals it under this install's key. It is never written to the app's settings file, "
      + "and it never reaches us. A hosted account's session is not typed at all: the engine "
      + "establishes that itself, and this window never holds it.",
    );
    /* THE HALF THAT WAS FALSE, named as a needle so the sentence cannot drift back to it. */
    expect(DOOR_COPY.installPasswordNote).not.toContain("never passes through the app's window");
    expect(DOOR_COPY.credReadyWhy("PC")).toContain("file beside the app's data");
    /* AND THE TWIN ON THE FIRST-RUN DOOR — one sentence trimmed and its pair left standing is
       how the first false claim survives its own fix. */
    expect(DOOR_COPY.localLead("PC")).toBe(
      "This computer connects to your mail server directly. Your password is stored on this PC, "
      + "encrypted under a key this install keeps here, and is never sent to us.",
    );
    expect(DOOR_COPY.localLead("PC")).not.toContain("keychain");
  });

  /**
   * THE FIVE SURFACES THAT ARE NOT COMPONENTS. Each is a pure function some pane calls during
   * its render, and each was a switch over English literals; a hook could not have reached any
   * of them. Driven here through the catalogue rather than through a render, which is the only
   * way to see that the German actually arrives.
   */
  it("the boot line, the error sentence, the mailto row, the mailbox row and the pane label", () => {
    setActiveCatalog("de", GERMAN as never);
    expect(bootSentence("replaying_wal")).toBe("Letzte Änderungen werden nachgezogen…");
    expect(bootSentence("a phase this build has never heard of"))
      .toBe("Postfach wird geöffnet…");
    expect(errorSentence(new Error(""))).toBe("Etwas ist schiefgegangen und hat nicht gesagt, was.");
    expect(afterRequestSentence("settings-opened", "not-default"))
      .toBe("Die Windows-Einstellungen sind offen — wähle dort ohmail unter Standard-Apps.");
    expect(stateValue("not-default")).toBe("Eine andere App");
    // The brand is not a key and stays the brand.
    expect(stateValue("default")).toBe("ohmail");
    expect(mailboxRowWhy(null)).toBe("Das Postfach, das diese ohmail-Installation organisiert.");
    expect(mailboxRowWhy({ name: "ohmail Cloud", nobody: false }))
      .toBe("Das Postfach, das diese ohmail-Installation liest. Organisiert wird es von ohmail Cloud.");
    expect(desktopPaneLabel()).toBe("Desktop");
  });

  /**
   * THE MACHINE'S OWN WORD. "Mac" and "PC" are proper nouns and travel; "computer" is an
   * ordinary noun and does not — German capitalises it. The test runner imports `platform.ts`
   * from source, where no bundler folded `__OHMAIL_PLATFORM__` in, so `MACHINE_WORD` resolves as
   * an unrecognised platform does and this is the "computer" arm.
   */
  it("the machine's word is translated too", () => {
    expect(machineWord()).toBe("computer");
    setActiveCatalog("de", GERMAN as never);
    expect(machineWord()).toBe("Computer");
  });
});

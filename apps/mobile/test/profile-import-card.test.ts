/** @vitest-environment jsdom */
/**
 * THE FOUND-SETTINGS QUESTION ON THE PHONE — the seam's four calls and the card's decisions.
 *
 * The organizer holds its gate and its settings write while a found document is unanswered, so
 * a phone with nothing to answer it with froze both for ever. These cases hold the
 * phone's half: the door is asked on the session's own transport, only a fully formed answer asks
 * anything, each press reaches its own route with the exact subject, and the words are the web's.
 * The engine's side, over a real server, is `apps/sidecar/test/phone-settings-document.imap.test.ts`.
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createElement as h, type ReactNode } from "react";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Copy, DECKS } from "../src/copy";
import { setActiveLocale } from "../src/i18n/locale";
import {
  answerProfileImport, questionOf, readImportStatus, readProfileImport, type ProfileImportQuestion, type ProfileImportSession,
} from "../src/net/profile-import";
/* @reads: apps/mobile/src/ui/ProfileImportCard.tsx apps/mobile/src/state/world.tsx */
import { mount } from "./_rendered-dom";

/* The two readers rendered: the card above the lists and Settings' panel, on one world and session. */
const scene = vi.hoisted(() => ({ world: null as unknown, session: null as unknown }));
vi.mock("react-native", async () => (await import("./_rendered-dom")).rnDom);
vi.mock("../src/net/connection", () => ({ useConnection: () => ({ state: { k: "live", session: scene.session } }) }));
vi.mock("../src/i18n/LocaleProvider", () => ({ useLocale: () => "en" }));
vi.mock("../src/ui/base", () => ({
  Button: (p: { label: string }) => h("button", null, p.label),
  Panel: (p: { children?: ReactNode }) => h("div", null, p.children),
  Txt: (p: { children?: ReactNode }) => h("span", null, p.children),
  useTopPad: () => 0,
}));

const APP = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const FOUND = {
  state: "found",
  fingerprint: "f".repeat(64),
  updatedAt: "2026-09-26T09:40:51.000Z",
  producer: { kind: "local", version: "0.25.1" },
  counts: { screener: 58, rules: 3, notifyRules: 0, tags: 1, awayResponder: false },
};

interface Sent { url: string; method: string; body: unknown }

/** A session whose transport records what it was asked and answers from a script. */
function sessionAnswering(answer: (url: string) => Response | Promise<Response>, apiBase: string | null = null): {
  session: ProfileImportSession; sent: Sent[]; fingerprints: Array<string | null>;
} {
  const sent: Sent[] = [];
  /** The fingerprint header each request carried, in order (absent: null). */
  const fingerprints: Array<string | null> = [];
  const session = {
    profile: { origin: "http://sidecar", apiBase },
    fetch: async (url: string, raw?: unknown) => {
      const init = raw as RequestInit | undefined;
      sent.push({
        url, method: init?.method ?? "GET",
        body: typeof init?.body === "string" ? JSON.parse(init.body) : null,
      });
      fingerprints.push(new Headers(init?.headers).get("x-ohmail-profile-fingerprint"));
      return answer(url);
    },
  };
  return { session, sent, fingerprints };
}

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("the door is read tolerantly — only a fully formed answer asks anything", () => {
  it("reads found, declined and newer, and everything else as none", () => {
    expect(questionOf(FOUND).state).toBe("found");
    expect(questionOf({ ...FOUND, state: "declined" }).state).toBe("declined");
    expect(questionOf({ state: "newer", v: 3 })).toEqual({ state: "newer", v: 3 });
    for (const odd of [
      null, {}, "found", { state: "none" }, { state: "too_large", fingerprint: "x", list: "rules", count: 9, max: 1 },
      { ...FOUND, fingerprint: "" }, { ...FOUND, counts: { ...FOUND.counts, rules: "3" } },
      { ...FOUND, producer: null }, { state: "newer", v: 2.5 }, { ...FOUND, state: "offered" },
    ]) {
      expect(questionOf(odd), JSON.stringify(odd)).toEqual({ state: "none" });
    }
  });

  it("asks on the session's own door, off its API base, and a failed read is null — never none", async () => {
    const paired = sessionAnswering(() => json(200, FOUND), "https://mail.example.test/api");
    expect((await readProfileImport(paired.session, "mb 1"))?.state).toBe("found");
    expect(paired.sent).toEqual([{ url: "https://mail.example.test/api/mailboxes/mb%201/profile-import", method: "GET", body: null }]);
    expect(await readProfileImport(sessionAnswering(() => json(500, {})).session, "m")).toBeNull();
    expect(await readProfileImport(sessionAnswering(() => { throw new Error("offline"); }).session, "m")).toBeNull();
  });
});

describe("each press reaches its own route with the exact subject", () => {
  it("Import applies the fingerprint shown, Not now declines it, Save replaces it", async () => {
    const { session, sent } = sessionAnswering((url) =>
      url.endsWith("/profile-import")
        ? json(200, { imported: FOUND.counts, skippedRules: 1, seq: 4 })
        : json(200, { dismissed: true }));
    const fp = { fingerprint: FOUND.fingerprint };
    expect(await answerProfileImport(session, "m", "import", fp))
      .toEqual({ kind: "done", imported: { ...FOUND.counts, signature: false }, skippedRules: 1, retiredRules: 0 });
    expect(await answerProfileImport(session, "m", "notNow", fp)).toEqual({ kind: "done", imported: null, skippedRules: 0, retiredRules: 0 });
    expect(await answerProfileImport(session, "m", "save", fp)).toEqual({ kind: "done", imported: null, skippedRules: 0, retiredRules: 0 });
    expect(await answerProfileImport(session, "m", "notNow", { v: 3 })).toMatchObject({ kind: "done" });
    expect(sent.map((s) => [s.method, s.url.replace("http://sidecar", ""), s.body])).toEqual([
      ["POST", "/mailboxes/m/profile-import", fp],
      ["POST", "/mailboxes/m/profile-import/decline", fp],
      ["POST", "/mailboxes/m/profile-import/replace", fp],
      ["POST", "/mailboxes/m/profile-import/decline", { v: 3 }],
    ]);
  });

});





describe("the phone and the browser say the same words", () => {
  it("the card's and the Settings row's static sentences are the web's, in both languages", async () => {
    const pairs: Array<[keyof typeof DECKS.en, string]> = [
      ["pfiTitle", "title"], ["pfiWillDo", "willDo"], ["pfiHeldRouting", "routingWhileOpen"],
      ["pfiImport", "import"], ["pfiImporting", "importing"],
      ["pfiLater", "later"], ["pfiDoneTitle", "doneTitle"], ["pfiDoneAction", "doneAction"],
      ["pfiErrorTitle", "errorTitle"], ["pfiErrorGeneric", "errorGeneric"], ["pfiErrorRetry", "errorRetry"],
      ["pfiNewerTitle", "newerTitle"], ["pfiAwayPart", "awayPart"], ["pfiSavedBody", "savedBody"],
      ["pfiReplace", "replace"], ["pfiReplacing", "replacing"], ["pfiReplaceNoteBare", "replaceNoteBare"],
      ["pfiReplacedTitle", "replacedTitle"], ["pfiSignaturePart", "signaturePart"],
      ["pfiSignatureReplacingPart", "signatureReplacingPart"], ["pfiDoneSignatureKept", "doneSignatureKept"],
    ];
    for (const lang of ["en", "de"] as const) {
      const web = (await import(`../../webapp/messages/${lang}.json`)).default.profileImport as Record<string, string>;
      for (const [phone, key] of pairs) expect(DECKS[lang][phone], `${lang} ${key}`).toBe(web[key]);
      expect(DECKS[lang].pfiLede("X")).toBe(web.lede!.replace("{address}", "X"));
      expect(DECKS[lang].pfiReplaceNote("X")).toBe(web.replaceNote!.replace("{details}", "X"));
      expect(DECKS[lang].pfiSavedTitle("X")).toBe(web.savedTitle!.replace("{address}", "X"));
    }
  });
});

describe("a press the organizer finishes (202), on the phone's own door", () => {
  it("a 202 is `importing` with its ticket — never a refusal, never 'done'", async () => {
    const door = sessionAnswering(() => json(202, { state: "importing", fingerprint: "f".repeat(64), reason: "slow" }));
    expect(await answerProfileImport(door.session, "m", "import", { fingerprint: "f".repeat(64) }))
      .toEqual({ kind: "importing", fingerprint: "f".repeat(64), reason: "slow" });
  });

  it("the status read settles it: done with what arrived, or the door's refusal; importing is no answer yet", async () => {
    const counts = { screener: 1, rules: 2, notifyRules: 0, tags: 1, awayResponder: false };
    const done = sessionAnswering(() => json(200, { state: "imported", imported: counts, skippedRules: 1 }));
    expect(await readImportStatus(done.session, "m", "f")).toEqual({ kind: "done", imported: { ...counts, signature: false }, skippedRules: 1, retiredRules: 0 });
    // The fingerprint is a hash of the settings: a header, never the URL.
    expect(done.sent[0]!.url).toBe("http://sidecar/mailboxes/m/profile-import/status");
    expect(done.fingerprints).toEqual(["f"]);
    const refused = sessionAnswering(() => json(200, { state: "refused", reason: "changed", message: "The settings changed." }));
    expect(await readImportStatus(refused.session, "m", "f")).toEqual({ kind: "refused", status: 200, message: "The settings changed." });
    const waiting = sessionAnswering(() => json(200, { state: "importing", fingerprint: "f" }));
    expect(await readImportStatus(waiting.session, "m", "f")).toBeNull();
  });

  it("an older door that reads only the query (400 validation_failed) is asked once more by query", async () => {
    const older = sessionAnswering((url) => (url.includes("?")
      ? json(200, { state: "refused", reason: "changed", message: "The settings changed." })
      : json(400, { error: { code: "validation_failed", message: "fingerprint is required" } })));
    expect(await readImportStatus(older.session, "m", "f")).toEqual({ kind: "refused", status: 200, message: "The settings changed." });
    expect(older.sent.map((r) => r.url)).toEqual([
      "http://sidecar/mailboxes/m/profile-import/status", "http://sidecar/mailboxes/m/profile-import/status?fingerprint=f",
    ]);
    expect(older.fingerprints).toEqual(["f", null]);
    // Any other refusal is no answer yet, and is not asked again.
    const gone = sessionAnswering(() => json(404, { error: { code: "not_found", message: "mailbox not found" } }));
    expect(await readImportStatus(gone.session, "m", "f")).toBeNull();
    expect(gone.sent).toHaveLength(1);
  });

});


import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  COPY_CENSUS_ROOTS,
  filesHandedAReader, checkForwardedReader,
  HANDED_READERS,
  handedReaderNamespaces,
  isProse,
  mountedScreenerReaderBindings,
  scanCopy,
  scanKeyReads,
  type CopyFinding,
} from "./copy-census.scan.js";
import { EXEMPT, UNTRANSLATED } from "./copy-census.ledger.js";

/**
 * ═══ EVERY WORD ON SCREEN COMES FROM THE CATALOGUE ════════════════════════════════════════
 *
 * The gap this closes, exactly: with Language = Deutsch the Screener drew a German rail, German
 * filter chips and an ENGLISH decision bar — "Receipts", "Screen out", "this sender", "whole
 * domain", "Becomes a rule — future mail from … files automatically." The words were literals in
 * `packages/ui/src/composites/DecisionBar.tsx`, which is the one place in this tree that cannot
 * read `messages/*.json`. The German for four of them was already in the catalogue; nothing
 * connected the two, and nothing could tell.
 *
 * Twelve other composites had the same shape, and three of them were worse than a literal in the
 * markup — an English DEFAULT on an optional prop (`doneLabel = "Done → next"`,
 * `placeholder = "Type a command…"`, `label = "Verification code"`), which compiles, renders, and
 * is wrong only in the locale nobody on the team reads.
 *
 * So: `packages/ui` composites take their words as props; the shell and views resolve them; and
 * this file is what stops the next one. `pnpm typecheck` cannot see a string, and neither can a
 * suite that renders in English.
 *
 * The scan is `./copy-census.scan.ts`; the dispositions are `./copy-census.ledger.ts`. Both
 * directions are enforced, so the ledger cannot rot and the scan cannot be quietly narrowed.
 */
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

const findings: CopyFinding[] = scanCopy(REPO);
const distinct = (rows: CopyFinding[]): Set<string> => new Set(rows.map((r) => r.text));
const byFile = new Map<string, CopyFinding[]>();
for (const f of findings) {
  const rows = byFile.get(f.file) ?? [];
  rows.push(f);
  byFile.set(f.file, rows);
}

describe("the copy census — the scan itself", () => {
  /**
   * A SCAN OVER NOTHING FINDS NOTHING AND PASSES, which is the failure mode every census in this
   * repo has had to be defended against. The floor is deliberately far below the real number:
   * it catches a broken walk, not a lane that closed strings.
   */
  it("reads the interface sources, and says so with a number", () => {
    expect(COPY_CENSUS_ROOTS.length).toBe(7);
    expect(findings.length).toBeGreaterThan(50);
    expect(byFile.size).toBeGreaterThan(5);
  });

  /** The prose rule, pinned by example — it is what decides whether a finding exists at all. */
  it("prose is a phrase or a label; class names, DOM tokens and keys are not", () => {
    for (const yes of ["Screen out", "whole domain", "Stop", "Suggestions", "Becomes a rule"]) {
      expect(isProse(yes), `${yes} should be prose`).toBe(true);
    }
    for (const no of ["scn-bulk", "status", "ohbox", "aria-live", "px", "j k"]) {
      expect(isProse(no), `${no} should not be prose`).toBe(false);
    }
  });

  it("a string's own method called with a literal on a key is not a handed reader; a namespace's reader in a record is", () => {
    const tree = fs.mkdtempSync(path.join(os.tmpdir(), "copy-census-"));
    const write = (rel: string, text: string): void => {
      fs.mkdirSync(path.dirname(path.join(tree, rel)), { recursive: true });
      fs.writeFileSync(path.join(tree, rel), text);
    };
    write("apps/webapp/messages/en.json", JSON.stringify({ search: { title: "Search" } }));
    const takes = 'import type { Translator } from "./text.js";\n';
    write("src/route.ts", `${takes}export const route = (key: string): number => key.indexOf(".");\n`);
    write("src/record.ts", `${takes}export const say = (text: Record<string, Translator>): string => text.search("title");\n`);
    try {
      expect(filesHandedAReader(tree, ["src"])).toEqual(["src/record.ts"]);
      for (const root of COPY_CENSUS_ROOTS) fs.mkdirSync(path.join(tree, root), { recursive: true });
      write("packages/ui/src/sample.tsx", `function props() {
        return { style: { "--row-width": "Visible phrase" }, title: "--row-width" };
      }`);
      expect(scanCopy(tree).map((row) => row.text)).toEqual(["Visible phrase", "--row-width"]);
    } finally {
      fs.rmSync(tree, { recursive: true, force: true });
    }
    {
      const tree = fs.mkdtempSync(path.join(os.tmpdir(), "copy-census-"));
      const file = "packages/app-logic/src/place-list/verbs.ts";
      const target = path.join(tree, file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.mkdirSync(path.join(tree, "apps/webapp/messages"), { recursive: true });
      fs.writeFileSync(path.join(tree, "apps/webapp/messages/en.json"), JSON.stringify({ screening: {} }));
      const bridge = fs.readFileSync(path.join(REPO, file), "utf8");
      fs.writeFileSync(target, bridge + '\nexport const extra = (t: Translator) => t("missing.message");\n');
      try {
        checkForwardedReader(tree);
        expect(filesHandedAReader(tree, ["packages/app-logic/src"])).toEqual([file]);
      } finally {
        fs.rmSync(tree, { recursive: true, force: true });
      }
    }
  });

});

describe("every user-visible string is either in the catalogue or dispositioned", () => {
  it("no interface source writes a word that no ledger row accounts for", () => {
    const unaccounted: string[] = [];
    for (const [file, rows] of byFile) {
      if (file in UNTRANSLATED) continue;
      const allowed = new Set((EXEMPT[file] ?? []).map((e) => e.text));
      for (const text of distinct(rows)) {
        if (!allowed.has(text)) {
          const at = rows.find((r) => r.text === text)!;
          unaccounted.push(`${file}:${at.line} [${at.kind}] ${JSON.stringify(text)}`);
        }
      }
    }
    expect(
      unaccounted,
      "a component is writing its own words. Move them to `apps/webapp/messages/{en,de}.json` "
        + "and pass them in as props — or, if the string is a brand, a keycap or code, add a row "
        + "to `copy-census.ledger.ts` saying which.",
    ).toEqual([]);
  });

  it("no ledger exemption has rotted — every row still matches a live string", () => {
    const stale: string[] = [];
    for (const [file, rows] of Object.entries(EXEMPT)) {
      const live = distinct(byFile.get(file) ?? []);
      for (const row of rows) {
        if (!live.has(row.text)) stale.push(`${file}: ${JSON.stringify(row.text)}`);
      }
    }
    expect(stale, "these exemptions name strings that are gone — delete the rows").toEqual([]);
  });

  it("every exemption gives a reason", () => {
    for (const [file, rows] of Object.entries(EXEMPT)) {
      for (const row of rows) {
        expect(row.why.length, `${file}: ${row.text} has no reason`).toBeGreaterThan(10);
      }
    }
  });
});

describe("every key the code reads is in BOTH catalogues", () => {
  /**
   * THE SUITE DOES NOT FAIL ON A MISSING KEY, which is why this is here rather than left to the
   * render tests. `use-intl` reports `MISSING_MESSAGE` through its error channel and renders the
   * dotted key; every assertion about structure still passes. Measured on 2026-09-03: a missing
   * `palette.ariaLabel` produced thousands of stderr lines across the webapp suite and exit code 0,
   * while the shell was drawing `palette.ariaLabel` as the palette's accessible name.
   *
   * BOTH catalogues, not just English: `fillFrom` covers a German gap with the English sentence,
   * so a key missing from `de.json` alone renders English rather than a raw key — quieter, and
   * exactly the half-English screen this lane exists to end.
   */
  const KEY_ROOTS = ["apps/webapp/app/shell", "packages/app/src/stream", "apps/webapp/app/components/sender-menu", "packages/letter-body/src", "packages/app-logic/src", "apps/desktop/src", "apps/paired-page/src"];
  const cat = (lang: "en" | "de"): Record<string, unknown> =>
    JSON.parse(fs.readFileSync(path.join(REPO, `apps/webapp/messages/${lang}.json`), "utf8"));
  const EN = cat("en");
  const DE = cat("de");
  const at = (root: Record<string, unknown>, dotted: string): unknown =>
    dotted.split(".").reduce<unknown>(
      (o, k) => (o != null && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined),
      root,
    );

  const reads = scanKeyReads(REPO, KEY_ROOTS);

  it("finds the reads at all", () => {
    expect(reads.length).toBeGreaterThan(500);
  });

  /**
   * A HOOK HANDED ITS READER binds no `useTranslations`, so without its row in `HANDED_READERS`
   * every key it reads is outside this census and the case below stays green over a key no
   * catalogue has. Three cases keep the table honest: each row's file still resolves reads, each
   * row says what its glue binds, and a file that takes a `Translator`, binds none and reads a key
   * through one has a row.
   */
  it("reads every file that is handed its reader", () => {
    const readers = Object.entries(HANDED_READERS);
    const empty = readers.filter(([file, { forwardsTo }]) => !forwardsTo && !reads.some((r) => r.file === file))
      .map(([file]) => file);
    expect(empty, "these files are handed a reader and the scan resolved no key in them").toEqual([]);
    for (const [file, row] of readers) {
      if (!row.forwardsTo) continue;
      expect(reads.filter((r) => r.file === file), `${file} forwards its reader without calling it`).toEqual([]);
      expect(reads.some((r) => r.file === row.forwardsTo), `${row.forwardsTo} reads the forwarded words`).toBe(true);
      expect(handedReaderNamespaces(REPO, KEY_ROOTS, row.glue)).toEqual(new Set(Object.values(row.readers).flat()));
    }
    const owner = "packages/app-logic/src/keys/keymap.ts";
    expect(reads.filter((r) => r.file === owner && r.dotted === "cursor.placed")).toHaveLength(1);
    expect(handedReaderNamespaces(REPO, KEY_ROOTS, HANDED_READERS[owner]!.glue)).toEqual(new Set(["cursor"]));
  });

  it("each handed reader's namespace is the one its caller binds", () => {
    expect(mountedScreenerReaderBindings(REPO)).toEqual({
      state: { t: "screener", ts: "screening", tWhy: "ohbox", tSession: "session" },
      suggestions: { t: "screener", tAi: "aiRefusal" },
    });

    const drift: string[] = [];
    for (const [file, row] of Object.entries(HANDED_READERS)) {
      const table = [...new Set(Object.values(row.readers).flat())].sort();
      const glued = [...handedReaderNamespaces(REPO, KEY_ROOTS, row.glue)].map(String).sort();
      if (JSON.stringify(table) !== JSON.stringify(glued)) {
        drift.push(`${file}: the table says ${JSON.stringify(table)}, ${JSON.stringify(row.glue)} binds ${JSON.stringify(glued)}`);
      }
    }
    expect(drift).toEqual([]);
  });

  it("every file that takes a Translator, binds none and reads a key has its readers in the table", () => {
    checkForwardedReader(REPO);
    const unlisted = filesHandedAReader(REPO, KEY_ROOTS).filter((file) => !(file in HANDED_READERS));
    expect(unlisted, "add a row to HANDED_READERS in copy-census.scan.ts").toEqual([]);
  });

  /**
   * THE OTHER DIRECTION, FOR ONE KEY. `screening.ruleRetro` ("· applies to the N messages already
   * here") shipped in both catalogues and was rendered by nothing — and a string with no consumer
   * is also the shape a needle-based test reads as covered. It went rather than gaining a surface:
   * the toggle's own note already states the count. The live sibling keeps this honest — without
   * it the case passes on a scan that sees nothing in this namespace at all.
   */
  it("the retro recommendation nobody rendered is gone, and its live sibling is not", () => {
    expect(at(EN, "screening.ruleRetro"), "a string with no surface is back in en.json").toBeUndefined();
    expect(at(DE, "screening.ruleRetro"), "a string with no surface is back in de.json").toBeUndefined();
    expect(reads.some((r) => r.dotted === "screening.ruleRetro")).toBe(false);
    expect(typeof at(EN, "screening.retroToggle")).toBe("string");
    expect(typeof at(DE, "screening.retroToggle")).toBe("string");
    expect(reads.some((r) => r.dotted === "screening.retroToggle")).toBe(true);
  });

  it("no `t(\"…\")` names a key the catalogues have not got", () => {
    const missing = reads
      .filter((r) => typeof at(EN, r.dotted) !== "string" || typeof at(DE, r.dotted) !== "string")
      .map((r) => `${r.file}:${r.line}  ${r.dotted}`
        + `  en=${typeof at(EN, r.dotted)} de=${typeof at(DE, r.dotted)}`);
    expect(
      [...new Set(missing)],
      "these render as the raw dotted key. Add them to messages/en.json AND messages/de.json.",
    ).toEqual([]);
  });
});

describe("the desktop window's untranslated panes — ratcheted, not waived", () => {
  /**
   * The count is EXACT in both directions on purpose. A lane translating a pane has to edit the
   * number down in the same commit, and a lane adding an English literal to one of these files
   * goes red — so "these are known" cannot quietly become "these grew".
   */
  it("each recorded pane holds exactly the number of strings the ledger claims", () => {
    const drift: string[] = [];
    for (const [file, row] of Object.entries(UNTRANSLATED)) {
      const live = distinct(byFile.get(file) ?? []).size;
      if (live !== row.count) drift.push(`${file}: ledger says ${row.count}, scan found ${live}`);
    }
    expect(
      drift,
      "a recorded pane changed. Fewer: edit the count down. More: a new English literal was added "
        + "to a file that is already an open German gap.",
    ).toEqual([]);
  });

  it("every recorded pane still exists and still has strings", () => {
    for (const file of Object.keys(UNTRANSLATED)) {
      expect(byFile.has(file), `${file} is in the ledger but the scan found nothing there`).toBe(true);
    }
  });

  it("a pane is either untranslated or exempted, never both", () => {
    for (const file of Object.keys(UNTRANSLATED)) {
      expect(EXEMPT[file], `${file} is in both tables`).toBeUndefined();
    }
  });
});

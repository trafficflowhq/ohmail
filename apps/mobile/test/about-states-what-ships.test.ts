/** About describes this build without promising a future update. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DECKS } from "../src/copy";
import en from "../../../packages/app/messages/phone.en.json";
import de from "../../../packages/app/messages/phone.de.json";

/** What a sentence says when it promises something this build does not have yet. */
const PROMISE: Record<string, RegExp> = {
  en: /\b(?:later|future|coming) updates?\b|\bcoming soon\b|\barrives? (?:with|in) a (?:later|future)\b|\bwill (?:arrive|ship|be added)\b/i,
  de: /\b(?:späteren?|künftigen?|kommenden?) Updates?\b|\bkommt (?:mit|bald|später)\b|\bdemnächst\b/i,
};

const settings = readFileSync(new URL("../web/src/remaining-settings.tsx", import.meta.url), "utf8");
const rendered = [...settings.matchAll(/onThisPhone\.(\w+)/g)].map((match) => match[1]!);

describe("the About block states what this build is, and promises nothing", () => {
  it.each(["en", "de"] as const)("no sentence anywhere in %s promises a later update", (lang) => {
    const deck = DECKS[lang];
    const about = { en, de }[lang].phoneSettings.onThisPhone;
    const { backup, ...notes } = about;
    expect(rendered).toContain("backup");
    for (const key of rendered) expect(about).toHaveProperty(key);
    const strings = [...Object.entries(deck), ...Object.entries(notes), ...Object.entries(backup)]
      .filter((entry): entry is [string, string] => typeof entry[1] === "string");
    expect(strings.length).toBeGreaterThan(100);
    expect(strings.filter(([, s]) => PROMISE[lang]!.test(s)).map(([k]) => k)).toEqual([]);
    expect(deck).not.toHaveProperty("aboutOnDevice");
    expect(deck).not.toHaveProperty("aboutOnDeviceBackup");
  });

  it("the rule refuses the sentence that shipped — its positive control", () => {
    expect(PROMISE.en!.test("Compose from scratch arrives with a later update.")).toBe(true);
    expect(PROMISE.de!.test("Neue Nachrichten schreiben kommt mit einem späteren Update.")).toBe(true);
    expect(PROMISE.en!.test("reading, triage, reply, forward, tags and search are live.")).toBe(false);
    expect(PROMISE.de!.test("Lesen, Sortieren, Antworten, Weiterleiten, Tags und Suche sind live.")).toBe(false);
  });
});

import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * THE WEB AND DESKTOP CATALOGUE HOLDS EVERY SENTENCE THE FIRST RUN AND THE JOIN SAY.
 *
 * The first run's stage, the connect form and the join are drawn by the shared app package, whose own catalogue files
 * (`packages/app/messages/`) its tests read. The web and the desktop app read ONE other catalogue
 * (`apps/webapp/messages/`). A sentence added to the package's file and not to that one passes every test of the
 * package and ships as an unlabelled control: setup's "Add a mailbox" was an empty button, the connection test's
 * answer without a folder count and the join's "sent again" line were blank. So every key of the namespaces those
 * screens read is asked of the catalogue the apps load, in English and in German.
 *
 * WATCHED RED: before the three keys were added, this named `onboarding.addMailbox`, `onboarding.probeOkUncounted`
 * and `join.sentResent` for both languages.
 */
const ROOT = resolve(__dirname, "..");
const read = (rel: string): Record<string, unknown> =>
  JSON.parse(readFileSync(resolve(ROOT, rel), "utf8")) as Record<string, unknown>;

/** Every leaf of a namespace, by its dotted path. */
function leaves(value: unknown, at: string): string[] {
  if (value === null || typeof value !== "object") return [at];
  return Object.entries(value as Record<string, unknown>).flatMap(([key, inner]) => leaves(inner, `${at}.${key}`));
}

/** The package's catalogue file, and the namespaces of it the first run, the connect form and the join read. */
const READ = [
  { file: "mailboxes", namespaces: ["onboarding", "mailboxes", "providerPicker"] },
  { file: "doors", namespaces: ["join"] },
  { file: "screener", namespaces: ["seed", "screener"] },
] as const;

describe("the catalogue the web and the desktop load", () => {
  for (const locale of ["en", "de"] as const) {
    it(`holds every sentence setup and the join say (${locale})`, () => {
      const loaded = read(`apps/webapp/messages/${locale}.json`);
      const missing: string[] = [];
      let asked = 0;
      for (const { file, namespaces } of READ) {
        const own = read(`packages/app/messages/${file}.${locale}.json`);
        for (const namespace of namespaces) {
          const held = new Set(leaves(loaded[namespace], namespace));
          for (const key of leaves(own[namespace], namespace)) {
            asked += 1;
            if (!held.has(key)) missing.push(key);
          }
        }
      }
      expect(asked, "the namespaces were not read").toBeGreaterThan(300);
      expect(missing).toEqual([]);
    });
  }
});

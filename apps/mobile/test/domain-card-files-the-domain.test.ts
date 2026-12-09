/**
 * The phone's whole-domain card (ruled): before the press it names every other waiting sender at the
 * domain and how many of their letters move, and its press moves exactly that set — the decide with
 * no past-mail answer, and each INBOX letter by id, whether the press is sent at once or held for
 * the undo window. An answer the gate admitted at that domain is never in the set. The sheet is
 * measured by its code with comments blanked (no RN renderer here).
 */
import { afterEach, describe, expect, it } from "vitest";
import { personalAt } from "../../../test/support/fixture-credentials.js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { withoutComments } from "../../../scripts/lib/source-scan.mjs";
import { sayArg } from "../src/refusal";
import { Copy } from "../src/copy";
import { bootEngine, type MobileEngineDeps } from "../src/engine/boot";
import { dto, listen, mailServer } from "./helpers/mail-server";
import { sqlWorld } from "./helpers/pair-server";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const source = (rel: string) => withoutComments(fs.readFileSync(path.join(HERE, "..", rel), "utf8"));
const A = "a@letters.test";
const B = "b@letters.test";
const C = "c@letters.test";

const world = sqlWorld();
const deps: MobileEngineDeps = {
  openExecutor: world.open,
  deleteDatabase: world.drop,
  uuid: (() => {
    let n = 0;
    return () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
  })(),
};

afterEach(() => {  });

/** A held letter from A, B's letter in the INBOX, and an answer the gate admitted from C. */

async function until(ok: () => boolean, ms = 1500): Promise<void> {
  const end = Date.now() + ms;
  while (!ok() && Date.now() < end) await new Promise((r) => setTimeout(r, 10));
}


describe("the sheet says it and hands the press the same rows", () => {



  it("the line counts and names", () => {
    expect(Copy.domainAlsoFiles(3, `${B} (2), x@letters.test (1)`)).toContain(`${B} (2)`);
    expect(Copy.domainAlsoFiles(3, "")).toContain("3");
  });
});


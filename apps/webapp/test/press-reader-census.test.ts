import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { pressReaderSites } from "../../../scripts/lib/press-readers.mjs";

/**
 * EVERY PRESS READER ON THE WEB, CLASSIFIED — the phone's census over this root. A press a newer
 * one replaced settles `superseded` and must say nothing: `says-done` sites carry a `superseded`
 * arm, `via-pressVerdict` sites read the one reading, `refusal-only` sites speak only for a
 * refusal. A new `mutate(`/`dispatch(` site whose status meets a literal is classified here.
 */
const ROOT = resolve(__dirname, "..");
const SITES: Record<string, ReadonlyArray<"refusal-only" | "says-done" | "via-pressVerdict">> = {
  "../../packages/app-logic/src/writing/compose-autosave.ts": ["refusal-only", "refusal-only"], // discard recovery and a refused save keep the composer open
  "../../packages/app-logic/src/press/delete-undo.ts": ["refusal-only"],          // counts refusals and waits, says neither else
  "../../packages/app-logic/src/writing/mail-send.ts": ["refusal-only", "refusal-only"], // recover a saved press and retain a pending send receipt
  "../../packages/app-logic/src/press/press-verdict.ts": ["says-done"],           // moveInBatches — the moved count
  "../../packages/app-logic/src/writing/reply-autosave.ts": ["refusal-only"],       // a refused save ends the attempt
  "../../packages/app-logic/src/screener/screener-state.ts": [
    "refusal-only",     // a decision sent again under its own key: only the answer "already done" is turned
    "refusal-only",     // releaseHeld tallies refusals and records outstanding organizing installs
  ],
  "../../packages/app-logic/src/writing/scheduled-take-back.ts": ["says-done"],     // cancel send and edit, answered in `ended`
  "../../packages/app-logic/src/press/sender-screening.ts": [
    "says-done",        // the plan's rules and moves answer in `screeningToast`; a newer press that replaced one says nothing
    "says-done",        // the same dispatch and sentence for the presses' own moves
  ],
  "../../packages/app-logic/src/writing/shell-compose.ts": [
    "refusal-only",     // the adopted reply row is re-saved through the recovery path
    "refusal-only",     // a refused create clears its persisted recovery receipt
    "refusal-only",     // a closed letter stays local unless the save is confirmed
    "says-done",        // resolve a held draft, including when reopening it
    "via-pressVerdict", // discard
    "says-done",        // Undo restores a discarded reply as a saved draft
  ],
};

const walk = (d: string): string[] => readdirSync(d).flatMap((n) => {
  const p = join(d, n);
  if (n === "node_modules") return [];
  return statSync(p).isDirectory() ? walk(p) : /\.tsx?$/.test(n) ? [p] : [];
});

describe("the web's press readers", () => {
  it("every site is classified, in order, and every says-done site carries a superseded arm", () => {
    const found: Record<string, string[]> = {};
    for (const f of [...walk(join(ROOT, "app")), ...walk(join(ROOT, "../../packages/app-logic/src")), ...walk(join(ROOT, "../../packages/letter-body/src"))]) {
      const sites = pressReaderSites(readFileSync(f, "utf8"));
      if (sites.length === 0) continue;
      const rel = relative(ROOT, f);
      const table = SITES[rel] ?? [];
      found[rel] = sites.map((s, i) => {
        const cls = table[i] ?? "unclassified";
        if (cls === "says-done" && !s.superseded) return `${rel}:${s.line} says done with no superseded arm`;
        if (cls === "via-pressVerdict" && !s.viaVerdict) return `${rel}:${s.line} is not read through pressVerdict`;
        return cls;
      });
    }
    expect(found).toEqual(Object.fromEntries(Object.entries(SITES).map(([k, v]) => [k, [...v]])));

    // The three sender releases delegate to the same checked decision and its refusal handling.
    const src = readFileSync(join(ROOT, "../../packages/app-logic/src/screener/screener-state.ts"), "utf8");
    for (const [verb, args] of [
      ["allowScreened", "sender, dest"],
      ["notSpamToOhbox", 'row.sender, "ohbox"'],
      ["notSpamToPlace", "row.sender, dest"],
    ] as const) {
      const body = src.split(`  const ${verb} = `)[1]!.split("\n  };")[0]!;
      expect(body).toContain(`decide(${args}, { read: false, scope: "sender" })`);
      expect(body).not.toMatch(/\b(?:mutate|dispatch)\s*\(/);
    }
    expect(src).toContain("entry.commitTimer = setTimeout(() => commit(id), COMMIT_MS)");
    expect(src).toContain('settleOnward(pressVerdict(res).kind !== "refused")');
  });

  /** THE CONTROL: moveInBatches before the fix counted a replaced move as moved. */
  it("reads the old moveInBatches as a says-done site with no superseded arm", () => {
    const before = `export async function moveInBatches(ids, folder, dispatch) {
      const outs = await Promise.all(ids.map((messageId) => dispatch({ kind: "move", messageId, folder })));
      for (const o of outs) {
        if (o.status === "rolled_back") tally.refused++;
        else tally.moved++;
      }
    }`;
    expect(pressReaderSites(before)).toEqual([{ line: 2, superseded: false, viaVerdict: false }]);
  });

  it("follows a status handed to a function above the call, and still refuses one that does not handle it", () => {
    const handed = (arm: string, press: string) => pressReaderSites(`async function takeBack(engine, d) {
      const other = (status) => { if (status === "superseded") return; };
      const ended = async (status: string, late: boolean): Promise<void> => {
        ${arm}
        toast(status === "queued" ? "waits" : "cancelled");
      };
      const { status } = await engine.mutate({ kind: "draft_schedule_cancel", draftId: d.id });
      ${press}
    }`).map((site) => site.superseded);
    const arm = 'if (status === "superseded") return;';
    expect(handed(arm, "await ended(status, false);")).toEqual([true]);
    expect(handed("", "await ended(status, false);")).toEqual([false]);
    expect(handed(arm, 'if (status === "confirmed") toast("cancelled");')).toEqual([false]);
  });
});

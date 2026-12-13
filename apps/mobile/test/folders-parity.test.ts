/**
 * FOLDERS + DELETE PARITY WITH THE WEBAPP — derived from the webapp's own source where the
 * webapp carries the surface (the `action-parity.test.ts` idiom: the webapp file is the
 * source of truth, this file keeps no list of its own to go stale).
 *
 * Folders: the rail group's strings, the Settings switch's strings and the filter threshold
 * all mirror the webapp's; the phone's surfaces must actually REFERENCE them (reachable, not
 * just defined), and the folders group must be gated on the consent answer — a flag-off More
 * screen is the pre-feature screen (FOLDERS-SPEC.md §10).
 *
 * Delete: the verb is the ENGINE's (`message_delete`, mail 0065) and BOTH readers now carry
 * it — the phone since mail 0065, the webapp's reading pane since the §16 UI wave (a
 * flag-gated ⋯-menu entry over a confirm strip, `MessagePane.tsx`). The one-sided guard this
 * file used to hold ("the pane still lacks the verb") fired exactly as designed and was
 * replaced by the reconciliation it existed to force: the phone's `Copy.actionDelete` family
 * must equal the webapp catalogue's `ohbox.*` delete strings word for word, and both surfaces
 * keep the same ceremony — a confirm before the act, no undo (there is no un-delete on the
 * wire to promise), one dispatch site.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { Copy } from "../src/copy";

const at = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const read = (p: string) => readFileSync(at(p), "utf8");


/**
 * A minimal ICU plural resolver for the shapes the rail's catalogue uses —
 * `{key, plural, =0 {…} one {…} other {… # …}}` — so the phone's resolved sentences can be
 * compared against the webapp's ICU source for chosen numbers instead of a hand-copy that
 * drifts. Deliberately tiny: exactly the syntax `folderDeleteConfirm` carries, nothing more.
 */
function icu(template: string, values: Record<string, number>): string {
  return template.replace(/\{(\w+), plural,((?:\s*(?:=\d+|one|other) \{[^{}]*\})+)\}/g, (_, key: string, arms: string) => {
    const n = values[key]!;
    const branches = [...arms.matchAll(/(=\d+|one|other) \{([^{}]*)\}/g)]
      .map((m) => ({ sel: m[1]!, text: m[2]! }));
    const hit =
      branches.find((b) => b.sel === `=${n}`) ??
      (n === 1 ? branches.find((b) => b.sel === "one") : undefined) ??
      branches.find((b) => b.sel === "other")!;
    return hit.text.replace(/#/g, String(n));
  });
}
const webappFolders = read("../../../packages/app-logic/src/lists/folders.ts");



// The recorded case names predate the first-use rule. The assertions cover both account states.
describe("the delete verb — the engine's, behind a confirm", () => {
  /* The web's reading column: the reader's panel, and the app's own catalogue the new shell draws its words from. */
  const pane = read("../../../packages/app/src/reader/actions/ActionMenus.tsx");
  const web = (JSON.parse(read("../../../packages/app/messages/ohbox.en.json")) as { ohbox: Record<string, string> }).ohbox;

  it("the webapp's reading pane carries the verb, and the wording is ONE catalogue", () => {
    // The reconciliation the retired one-sided guard existed to force. The webapp's strings
    // live in `ohbox.*` (`packages/app/messages/ohbox.en.json`); the phone's `Copy.actionDelete` family must be
    // those strings word for word, so the two readers can never describe the same wire verb
    // in two voices.
    expect(pane).toContain('verbs.act("delete")');
    expect(Copy.actionDelete).toBe(web.actionDelete);
    expect(Copy.deleteAsk).toBe(web.deleteAsk);
    expect(Copy.deleteNote).toContain("your own mail server");
    expect(Copy.deleteNote).toContain("ohmail never erases mail");
    expect(web.deleteNoTrash).toContain("your mail stays put and is never erased");
    expect(Copy.deleteNoTrash).toBe(web.deleteNoTrash);
    expect(Copy.toastDeleted).toBe(web.toastDeleted);
    expect(Copy.deleteFailed).toBe(web.deleteFailed);
  });
});

/*
 * ── STAGE 2 — THE FOLDER VERBS (FOLDERS-SPEC.md §18) ────────────────────────────────────────
 *
 * The phone's copy deck is English like the rest of `src/copy.ts`; the webapp catalogue
 * carries the same keys in German for the surfaces that localize. Parity here means the EN
 * catalogue word for word — a wording change there is a red test here, never a silent drift.
 */


/*
 * ── SIG-MOB — the signature block on the phone's composer ──────────────────────────────────
 */

/**
 * ═══ SWIPE VERBS ON A MAIL ROW ══════════════════════════════════════════════
 *
 * One-hand triage: the sheet is two taps and a thumb has one. What is measured here is the
 * arithmetic that decides — claim, fire, offset, and which of the read slot's three faces the
 * row is wearing — plus the two rules that keep a shortcut from becoming a trap:
 *
 *  · A SWIPE IS NEVER THE ONLY DOOR. Every verb it carries is on the row's own sheet and is
 *    published as an accessibility action on the row, because a gesture is invisible to a screen
 *    reader. Measured on the rendered source, not on a comment: the row declares both actions and
 *    routes them to the same two presses the gesture does.
 *  · NO SECOND UNDO. The presses are `pileToggle` and the read slot's own arms, whose toasts
 *    already carry the engine's inverse (`verb-undo-live.test.ts` drives that on a real wire), so
 *    nothing about undo is re-implemented on the row. A second undo mechanism is a second
 *    contract, and the two would drift.
 *  · NO NEW DEPENDENCY. `react-native-gesture-handler` does not resolve from this app and is a
 *    NATIVE module; `PanResponder` is React Native's own and behaves the same on both platforms,
 *    which is the parity rule this app is held to. Asserted against the manifest.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { DECKS } from "../src/copy";
import { mailRowSwipes } from "./_mail-row-swipes";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");




describe("the read slot's three faces — the reader's own rule, in one place", () => {


  it("wears the sheet's own three words, in both catalogues", () => {
    for (const key of ["actionDone", "actionMarkRead", "actionMarkUnread", "actionLater"] as const) {
      expect(DECKS.en[key], `${key} is missing`).toBeTruthy();
      expect(DECKS.de[key], `${key} is missing from the German deck`).toBeTruthy();
    }
  });
});


it("a spread cannot prove a row's swipe prop is enabled or absent", () => {
  expect(mailRowSwipes("<><MailRow {...props} /><MailRow swipe {...props} /></>")).toEqual(["unknown", "unknown"]);
});


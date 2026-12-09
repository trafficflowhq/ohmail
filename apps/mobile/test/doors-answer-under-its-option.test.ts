/**
 * THE ANSWER STANDS UNDER THE OPTION THAT WAS PRESSED. Pressing ohmail Cloud put its
 * answer under Your own computer, in a card headed "Add a server" over four answers two of which
 * are not servers. There is no React Native renderer in this workspace (`fourth-door.test.ts`
 * says why), so the tree is read from `Doors.tsx` with the TypeScript parser: every `<Result>`
 * must sit inside the `<Door>` it answers for. The decisions are driven through `doors-answer.ts`.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { DECKS } from "../src/copy";



const attrsOf = (n: ts.JsxElement | ts.JsxSelfClosingElement): ts.JsxAttributes =>
  ts.isJsxElement(n) ? n.openingElement.attributes : n.attributes;


/** The `Doors` component's own body — the list a person sees. */


/** The `<Door>` element a node renders inside, by its `name` — `null` when it stands outside every door. */

const DOOR_OF_NAME: Record<string, string> = {
  "Copy.doorCloud": "cloud",
  "Copy.doorOwnServer": "self",
  "Copy.doorDesktop": "desktop",
  "Copy.doorPhone": "phone",
};


describe("the heading names what the four choices are", () => {

  it("says it in both languages", () => {
    expect(DECKS.en.doorsHead).toBe("What organizes your mail");
    expect(DECKS.de.doorsHead).toBe("Was deine Mails organisiert");
  });
});


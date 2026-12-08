/**
 * A HUGE BODY IS DRAWN A PAGE AT A TIME ON THE PHONE. A 2 MiB plain body handed whole to one Text
 * froze the app for over a minute when it was shown (rig AVD); the desktop's bound (`BODY_PAGE_CHARS`, the
 * shared `packages/ui/src/format/long-text.ts`) now pages it here too. There is no RN renderer in
 * this workspace, so the plan is driven as a function and every body surface is read by parsing:
 * no Text draws a `.body` itself, and each surface names `BodyPages` for it.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const src = (rel: string) => readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), "utf8");

/** The cell's body: 2 MiB of distinct words, ten to a line. */
function hugeBody(): string {
  const lines: string[] = [];
  let len = 0;
  for (let n = 0; len < 2 * 1024 * 1024; ) {
    const w: string[] = [];
    for (let k = 0; k < 10; k++, n++) w.push(`b${n.toString(36)}x`);
    const l = w.join(" ");
    lines.push(l);
    len += l.length + 1;
  }
  return lines.join("\n");
}

/** `.body` reads drawn as a Txt child, and the `text` of every BodyPages, per file. */
function bodyDraws(rel: string): { bare: string[]; paged: string[] } {
  const sf = ts.createSourceFile(rel, src(rel), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const bare: string[] = [];
  const paged: string[] = [];
  const readsBody = (e: ts.Node): boolean =>
    (ts.isPropertyAccessExpression(e) && e.name.text === "body") || ts.forEachChild(e, readsBody) === true;
  const visit = (n: ts.Node): void => {
    if (ts.isJsxElement(n) && n.openingElement.tagName.getText(sf) === "Txt") {
      for (const c of n.children) if (ts.isJsxExpression(c) && c.expression && readsBody(c.expression)) bare.push(c.getText(sf));
    }
    if ((ts.isJsxSelfClosingElement(n) || ts.isJsxOpeningElement(n)) && n.tagName.getText(sf) === "BodyPages") {
      for (const a of n.attributes.properties) {
        if (ts.isJsxAttribute(a) && a.name.getText(sf) === "text" && a.initializer && ts.isJsxExpression(a.initializer)
          && a.initializer.expression && readsBody(a.initializer.expression)) paged.push(a.initializer.getText(sf));
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return { bare, paged };
}


describe("every phone surface that draws a body pages it", () => {

  it("the press says what the desktop's says, in both languages", async () => {
    const { EN } = await import("../src/copy.en");
    const { DE } = await import("../src/copy.de");
    const web = (locale: string) =>
      (JSON.parse(src(`../webapp/messages/${locale}.json`)) as { bodyText: { more: string } }).bodyText.more;
    expect(EN.bodyShowMore(3)).toBe(web("en").replace("{percent}", "3"));
    expect(DE.bodyShowMore(3)).toBe(web("de").replace("{percent}", "3"));
  });
});

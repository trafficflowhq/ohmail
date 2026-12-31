import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { ACTING, LEAN_PACKAGES, leftOutUnused, refuseReadOtherwise } from "../scripts/unused-parts.mjs";

/**
 * THE PHONE'S PAGE LEAVES OUT A FILE NOBODY USES A WORD OF. A file that does something for others while it is loaded, such
 * as arming the tips, would then go missing without an error, so the build names those files; this reads every file of the
 * packages and holds the list to it.
 */
const PACKAGES = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "packages");

/** Statements that touch their own file's values alone: a page that uses nothing of the file misses nothing. */
const OWN: Record<string, string> = {
  "client-engine/src/types.ts": "a type held by a value, and the prototype of its own table",
  "client-engine/src/notices/press.ts": "a type held by a value",
  "ui/src/primitives/TextField.tsx": "the name of its own component",
  "ui/src/mail/Settings/SettingLine.tsx": "a part hung on its own component",
  "app/src/calendar/place-region.ts": "fills its own table",
  "app/src/tags/colours.ts": "fills its own table",
  "app-logic/src/doors/qr.ts": "fills its own tables",
  "app-logic/src/session/session-truth.ts": "tells its own listeners, which only its users add",
};

/** What a file does while it is loaded beyond importing and declaring, and the files it imports for their effect alone. */
function atLoad(file: string, text: string): { acts: string[]; forEffect: string[] } {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const acts: string[] = [];
  const forEffect: string[] = [];
  for (const s of source.statements) {
    if (ts.isImportDeclaration(s)) {
      if (s.importClause === undefined && ts.isStringLiteral(s.moduleSpecifier)) forEffect.push(s.moduleSpecifier.text);
      continue;
    }
    if (ts.isExpressionStatement(s) && ts.isStringLiteral(s.expression)) continue; // "use client"
    if (
      ts.isExpressionStatement(s) || ts.isBlock(s) || ts.isIfStatement(s) || ts.isIterationStatement(s, false)
      || ts.isTryStatement(s) || ts.isSwitchStatement(s)
    ) acts.push(s.getText(source).replace(/\s+/g, " ").slice(0, 80));
  }
  return { acts, forEffect };
}

const files = LEAN_PACKAGES.flatMap((name) =>
  readdirSync(join(PACKAGES, name, "src"), { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && /\.tsx?$/.test(entry.name) && !entry.name.endsWith(".d.ts"))
    .map((entry) => {
      const path = join(entry.parentPath, entry.name);
      return { path, at: relative(PACKAGES, path), ...atLoad(path, readFileSync(path, "utf8")) };
    }));

describe("the files the page takes only for a word somebody uses", () => {
  it("are none that act while they are loaded", () => {
    expect(files.length).toBeGreaterThan(1000);
    expect(files.filter((f) => f.acts.length > 0 && leftOutUnused(f.path) && OWN[f.at] === undefined).map((f) => `${f.at}: ${f.acts[0]}`)).toEqual([]);
  });

  it("are none that another file imports for its effect alone, unless that file is an index the page never takes", () => {
    const missed = files.flatMap((f) => f.forEffect.filter((from) => from.startsWith(".") && !from.endsWith(".css")).flatMap((from) => {
      const to = resolve(dirname(f.path), from).replace(/\.js$/, "");
      return leftOutUnused(`${to}.ts`) ? [`${f.at} imports ${from}`] : [];
    }));
    expect(missed).toEqual([]);
  });

  it("are listed by names that still stand, and each exception still does something", () => {
    for (const at of ACTING) expect(files.some((f) => f.at === at), at).toBe(true);
    for (const at of Object.keys(OWN)) expect(files.find((f) => f.at === at)?.acts ?? [], at).not.toEqual([]);
  });

  it("never touch a style, a file of another package or an outside one", () => {
    expect(leftOutUnused(join(PACKAGES, "ui/src/base/base.css"))).toBe(false);
    expect(leftOutUnused(join(PACKAGES, "core/src/index.ts"))).toBe(false);
    expect(leftOutUnused("/elsewhere/ui/src/Button.tsx")).toBe(false);
    expect(leftOutUnused(join(PACKAGES, "ui/src/base/Primitives/Button.tsx"))).toBe(true);
  });
});

it("a file that arms something is seen, one that only declares is not", () => {
  expect(atLoad("a.ts", "import './b.js';\nwindow.addEventListener('x', () => {});").acts).toHaveLength(1);
  expect(atLoad("a.ts", "import './b.js';\nexport const a = 1;")).toEqual({ acts: [], forEffect: ["./b.js"] });
});

it("a CommonJS package other than React stops the build when one of these files imports it", () => {
  const file = relative(process.cwd(), join(PACKAGES, "ui/src/base/Primitives/Button.tsx"));
  const built = (path: string) => ({ inputs: { [file]: { imports: [{ path }] }, [path]: { imports: [], format: "cjs" } } });
  expect(() => refuseReadOtherwise(built("node_modules/react/index.js"))).not.toThrow();
  expect(() => refuseReadOtherwise(built("node_modules/some-parser/index.js"))).toThrow(/some-parser/);
});

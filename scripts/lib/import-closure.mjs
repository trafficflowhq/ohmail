import fs from "node:fs";
import path from "node:path";

/**
 * Which file a module specifier names, across the workspace: the packages, the specifiers a source spells, and the one
 * resolution rule. Type-only imports count too: TypeScript erases them, so no bundle shows them.
 */

/**
 * `@scope/name` → `{ dir, exports }` for each workspace package, read from the workspace itself.
 *
 * `exports` is carried because a package's SUBPATH IS NOT ITS FILENAME. `@trafficflow/db/mail`
 * resolves through the manifest to `./dist/schema-mail.js`, i.e. `src/schema-mail.ts` — guessing
 * `src/mail` finds nothing and the gate reports a published module as unpublishable. The manifest
 * is the only thing that knows the mapping, so it is read rather than inferred.
 */
export function workspacePackages(root) {
  const map = new Map();
  for (const area of ["packages", "apps"]) {
    const base = path.join(root, area);
    if (!fs.existsSync(base)) continue;
    for (const name of fs.readdirSync(base)) {
      const manifest = path.join(base, name, "package.json");
      if (!fs.existsSync(manifest)) continue;
      try {
        const pkg = JSON.parse(fs.readFileSync(manifest, "utf8"));
        if (pkg.name) map.set(pkg.name, { dir: `${area}/${name}`, exports: pkg.exports ?? null });
      } catch { /* an unreadable manifest is not this gate's business */ }
    }
  }
  return map;
}

/** The target of an `exports` entry, which may be a string or a conditions object. */
function exportTarget(entry) {
  if (typeof entry === "string") return entry;
  if (entry && typeof entry === "object") {
    for (const key of ["import", "default", "require", "types"]) {
      const t = exportTarget(entry[key]);
      if (t) return t;
    }
  }
  return null;
}

/**
 * Every module specifier in `src`, from `import`, `export … from`, `import type` and `require`. Two things
 * the obvious pattern gets wrong, both measured. The first shape
 * (`(?:^|\n)\s*(?:import|export)\s[\s\S]*?from…`) reported the published `db` barrel importing the Cloud
 * schema from a file that does not import it: `[\s\S]*?` crosses statement boundaries (a `from`-less
 * `export const` ran on into a doc comment discussing a removed import), and `\s` matches newlines so the
 * anchor drifted. So the gap between keyword and `from` is described POSITIVELY (identifiers, `*`, commas,
 * braces, whitespace, comments), unable to cross `=`/`;`/`:`/quote. Dynamic `await import(<a quoted specifier>)` is matched
 * too (a variable/template specifier is unmatchable — a stated limit). It is a SCAN, not a regex: the
 * positive-clause regex hung the publish gate at full CPU (overlapping lazy alternatives over doc comments — `http-adapter.ts` did not finish in an hour), so comments are skipped DETERMINISTICALLY (a block comment ends at its first terminator, a line comment at its newline) and the walk stops at the first char a clause cannot contain. */

/** What an import/export clause may contain outside a comment: names, punctuation, whitespace. */
const CLAUSE_CHAR = /[A-Za-z0-9_$*,{}\s]/;

/** The index after any run of ECMAScript whitespace at `i`.
 *
 * Horizontal-only (` `/`\t`) was too narrow: a `require(` or `import(` whose specifier sits on
 * the NEXT line — `require(\n  "expo/metro-config"\n)`, legal JavaScript and ordinary formatting
 * in a config file — has a newline between the paren and the string, so the horizontal scanner
 * saw no quote there and returned nothing. The dependency then vanished from the generated
 * manifest with no refusal. This skips at the STRUCTURAL boundaries of a call (after the keyword,
 * after `(`, before `)`), where any whitespace is legal and none of it ends the statement. */
const skipBlanks = (src, i) => {
  while (src[i] === " " || src[i] === "\t" || src[i] === "\n" || src[i] === "\r"
    || src[i] === "\f" || src[i] === "\v") i += 1;
  return i;
};

/**
 * `["']([^"']+)["']` at `i` → the specifier and the index after it, or `null`.
 *
 * The content class excludes both quote characters, so the first quote after the opener is
 * necessarily the closer — there is nothing to search for and nothing to back off from.
 */
function quotedSpecifier(src, i) {
  const q = src[i];
  if (q !== '"' && q !== "'") return null;
  let j = i + 1;
  while (j < src.length && src[j] !== '"' && src[j] !== "'") j += 1;
  if (j >= src.length || j === i + 1) return null; /* unterminated, or empty — `+` wants one char */
  return { spec: src.slice(i + 1, j), end: j + 1 };
}

/**
 * `(?:import|export)\s <clause> from[ \t]*["']…["']` beginning at `i`, or `null`.
 *
 * `from` is tried BEFORE each unit is consumed, which is what the lazy repetition did and what
 * makes `export { from } from "./x.js"` bind to the second one: the first `from` is offered, fails
 * for want of a quote after it, and is then eaten as ordinary clause text.
 */
function fromClause(src, i) {
  let k = i + 6; /* both keywords are six characters long */
  if (!/\s/.test(src[k] ?? "")) return null;
  k += 1;
  while (k < src.length) {
    if (src.startsWith("from", k)) {
      const s = quotedSpecifier(src, skipBlanks(src, k + 4));
      if (s) return s;
    }
    const c = src[k];
    if (c === "/" && src[k + 1] === "*") {
      const close = src.indexOf("*/", k + 2);
      if (close === -1) return null;
      k = close + 2;
      continue;
    }
    if (c === "/" && src[k + 1] === "/") {
      const nl = src.indexOf("\n", k + 2);
      if (nl === -1) return null;
      k = nl; /* `[^\n]*` stops AT the newline, which the clause then consumes as whitespace */
      continue;
    }
    if (!CLAUSE_CHAR.test(c)) return null; /* `;`, `=`, `:`, `(`, a quote — the statement ended */
    k += 1;
  }
  return null;
}

/** `import[ \t]*["']…["']` — a side-effect import. */
const bareImport = (src, i) => quotedSpecifier(src, skipBlanks(src, i + 6));

/** `import[ \t]*\([ \t]*["']…["']` — a dynamic import, wherever in the file it appears. */
function dynamicImport(src, i) {
  const k = skipBlanks(src, i + 6);
  if (src[k] !== "(") return null;
  return quotedSpecifier(src, skipBlanks(src, k + 1));
}

/** `require[ \t]*\([ \t]*["']…["'][ \t]*\)`. */
function requireCall(src, i) {
  const k = skipBlanks(src, i + 7);
  if (src[k] !== "(") return null;
  const s = quotedSpecifier(src, skipBlanks(src, k + 1));
  if (!s) return null;
  const close = skipBlanks(src, s.end);
  return src[close] === ")" ? { spec: s.spec, end: close + 1 } : null;
}

export function specifiersIn(src) {
  const out = [];
  /* `(?:^|\n)[ \t]*` for the two anchored forms: true while everything since the last newline is
   * horizontal whitespace. Tracked as the scan advances rather than searched for backwards. */
  let atStatementStart = true;
  const advance = (from, to) => {
    for (let j = from; j < to; j += 1) {
      atStatementStart = src[j] === "\n" || (atStatementStart && (src[j] === " " || src[j] === "\t"));
    }
  };

  let i = 0;
  while (i < src.length) {
    /* The alternatives in the order the pattern listed them, so the same text matches the same way. */
    let m = null;
    if (src.startsWith("import", i)) {
      if (atStatementStart) m = fromClause(src, i) ?? bareImport(src, i);
      m ??= dynamicImport(src, i);
    } else if (atStatementStart && src.startsWith("export", i)) {
      m = fromClause(src, i);
    } else if (src.startsWith("require", i)) {
      m = requireCall(src, i);
    }
    if (m) {
      out.push(m.spec);
      advance(i, m.end);
      i = m.end;
      continue;
    }
    advance(i, i + 1);
    i += 1;
  }
  return out;
}

/**
 * ONE resolution rule, `(importingFile, specifier) → repo-relative source file | null`. `null` means "not an
 * own-workspace module": a third-party package, or a specifier no static scan can follow.
 */
export function moduleResolver(root, fallbackRoot) {
  /* `fallbackRoot` is a SECOND tree to resolve in, for one caller: the publisher replaying history, whose
   * `root` is a materialized copy of ONE COMMIT'S PAYLOAD, not a whole repository. Two things are missing
   * and each broke a gate: the workspace manifests (without which every `@ohmail/*` specifier resolves to
   * nothing and is judged an undeclared third-party) and every file outside the payload roots, including the
   * private module an aliased stub is published in place of (`apps/webapp/app/api-client.ts`, imported by
   * seven published files and extracted by no payload root). So the commit's own tree is asked FIRST and
   * wins where it answers (making a file deleted since HEAD resolve at the commit that imported it), and the
   * working tree answers for the layout the commit's payload does not carry. Membership is a separate question. */
  const pkgs = new Map([
    ...(fallbackRoot ? workspacePackages(fallbackRoot) : []),
    ...workspacePackages(root),
  ]);

  /**
   * A source FILE that exists, trying the `.js`→`.ts` rewrite TypeScript's ESM output requires.
   *
   * `isFile` rather than `existsSync`, and the difference is not pedantry: `packages/services/src/`
   * holds both `mail.ts` and a `mail/` DIRECTORY. An `existsSync` on the extensionless candidate
   * matches the directory, which can never be a member of the published set, so twenty-nine imports
   * of the published `mail.ts` were reported as unresolvable against a target that is not a module
   * at all. A directory is never what a specifier names here — only `<dir>/index.ts` is — so the
   * bare candidate has to insist on a file.
   */
  const asSource = (p) => {
    const candidates = [
      p.replace(/\.js$/, ".ts"),
      p.replace(/\.js$/, ".tsx"),
      p,
      /* Extensionless, which is how the React tree imports its own modules (`../views/OhboxView`)
       * and how a bundler resolves them. All four suffixes, or the gate reports a file that is
       * published as though it were missing — a false refusal is as bad as a false pass here. */
      `${p}.ts`,
      `${p}.tsx`,
      `${p}/index.ts`,
      `${p}/index.tsx`,
    ];
    const isFileIn = (base, c) => {
      const abs = path.join(base, c);
      return fs.existsSync(abs) && fs.statSync(abs).isFile();
    };
    return candidates.find((c) => isFileIn(root, c))
      ?? (fallbackRoot ? candidates.find((c) => isFileIn(fallbackRoot, c)) ?? null : null);
  };

  return (rel, spec) => {
    /* Relative: resolve against this file's directory. */
    if (spec.startsWith(".")) {
      return asSource(path.posix.normalize(path.posix.join(path.posix.dirname(rel), spec)));
    }
    /* A workspace package: resolve the subpath to a source file. A bare package name means its
     * entry barrel. Anything outside the workspace is a third-party dependency. */
    const owner = [...pkgs.keys()]
      .filter((name) => spec === name || spec.startsWith(`${name}/`))
      .sort((a, b) => b.length - a.length)[0];
    if (!owner) return null;
    const sub = spec === owner ? "index" : spec.slice(owner.length + 1);
    const { dir, exports } = pkgs.get(owner);
    /* THE MANIFEST FIRST, the naive guess second. An `exports` map may point a subpath at a file
     * with a different name (`./mail` → `./dist/schema-mail.js`), and only the manifest knows.
     * `dist/x.js` is mapped back to `src/x.ts` the same way the engine closure does it: the
     * licence is about source, and the `.js` is a build product that is not in the tree. */
    const declared = exportTarget(exports?.[spec === owner ? "." : `./${sub}`]);
    const fromExports = declared
      ? asSource(`${dir}/${declared.replace(/^\.\//, "").replace("dist/", "src/")}`)
      : null;
    return fromExports ?? asSource(`${dir}/src/${sub}`) ?? asSource(`${dir}/${sub}`);
  };
}

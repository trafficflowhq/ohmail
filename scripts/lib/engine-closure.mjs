import fs from "node:fs";
import path from "node:path";

/** `packages/x/dist/a/b.js` → `packages/x/src/a/b.ts`; a `src` input is already the source. */
export function sourceForInput(input) {
  if (!input.includes("/dist/")) return input;
  return input.replace("/dist/", "/src/").replace(/\.js$/, ".ts");
}

/**
 * Every workspace module the seed's files import, transitively. A bundle's own list of inputs is not enough for a tree
 * that must compile: TypeScript erases `import type` before the bundler records an input. A file that `isDenied` refuses
 * is neither dropped nor included but returned as a refusal naming its importer.
 * @param o `{ root, seed, isDenied, specifiersIn, resolve }` → `{ files, refusals }`
 */
export function sourceClosure({ root, seed, isDenied, specifiersIn, resolve }) {
  const refusals = [];

  /* THE SEED IS JUDGED TOO, AND FOR A WHILE IT WAS NOT. This began `const included = new Set(seed)`, which
   * admitted every seed member unconditionally and consulted `isDenied` only for modules reached by
   * traversal — so the deny-list was advisory for the set that matters: any private file that becomes a
   * bundle input was published no matter what, and the publish exited 0. Not hypothetical:
   * `apps/worker/src/build-version.ts` and `packages/api/src/cookies.ts` were in the inputs AND deny-listed
   * and sat in the published closure behind a clean run (it never bit earlier because `build-engine.mjs`'s
   * census uses a DIFFERENT "private half" and reported zero). A deny-list that only governs traversal is
   * not one, so a denied seed member is refused with the file as its own importer — the artifact asked for it. */
  const included = new Set();
  const queue = [];
  for (const rel of seed) {
    if (isDenied(rel)) {
      refusals.push({ file: rel, specifier: "(the artifact conveys this file directly)", target: rel });
      continue;
    }
    included.add(rel);
    queue.push(rel);
  }

  while (queue.length) {
    const rel = queue.shift();
    if (!/\.(ts|tsx|mjs|js)$/.test(rel)) continue;
    let src;
    try {
      src = fs.readFileSync(path.join(root, rel), "utf8");
    } catch {
      continue;
    }
    for (const spec of specifiersIn(src)) {
      const target = resolve(rel, spec);
      /* Unresolvable means third-party (or a specifier no static scan can follow). Both are
       * outside this function's remit — the import-resolvability gate judges what is left. */
      if (!target || included.has(target)) continue;
      if (isDenied(target)) {
        refusals.push({ file: rel, specifier: spec, target });
        continue;
      }
      included.add(target);
      queue.push(target);
    }
  }

  return { files: [...included].sort(), refusals };
}

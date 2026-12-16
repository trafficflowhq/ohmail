import { build, type BuildOptions } from "esbuild";
import { expect, it } from "vitest";

const script = "../../../scripts/engine-bundle.mjs";
const { buildOptionsFor } = await import(script) as { buildOptionsFor(): BuildOptions };

it("opens the packaged store worker without initializing mail processing or the schema", async () => {
  const { metafile } = await build({
    ...buildOptionsFor(), write: false, metafile: true, logLevel: "silent",
  });
  const entry = Object.values(metafile.outputs)[0]!.entryPoint!;
  const seen = new Set<string>();
  function visit(path: string): void {
    if (seen.has(path)) return;
    seen.add(path);
    for (const edge of metafile.inputs[path]!.imports) {
      if (edge.external) continue;
      // Only the main thread takes this dynamic import. Follow the worker's dynamic imports too.
      if (edge.kind === "dynamic-import" && edge.path === "apps/sidecar/src/main.ts") continue;
      visit(edge.path);
    }
  }
  visit(entry);
  expect(seen.has("apps/sidecar/src/pglite-transport.ts")).toBe(true);
  expect([...seen].filter((path) => path.startsWith("packages/"))).toEqual([]);
}, 30_000);

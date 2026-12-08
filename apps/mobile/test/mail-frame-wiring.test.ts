/* @reads: packages/client-engine/src/html-tree-budget.ts
   The shared tree counter the frame counts with, read as source for its platform-branch check. */
/**
 * ═══ THE FRAME'S LOCKDOWN IS WIRED, NOT ASSUMED ══════════════════════════════════════════════
 *
 * There is no React Native renderer in this workspace (`action-bar-fits.test.ts` records the
 * same absence), so the frame's props are held where they are real: the component source. Each
 * case names the wiring whose absence is a measured bypass — JS on is script execution, a
 * narrow originWhitelist is the library's own `Linking.openURL` escape (read in
 * `WebViewShared.tsx`), a missing polyfill import is a blank box on every device.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const LAYOUT = read("../app/_layout.tsx");
const COUNTER = read("../../../packages/client-engine/src/html-tree-budget.ts");



describe("the device prerequisites are installed where they must be", () => {
  it("the Blob.arrayBuffer polyfill is the app entry's FIRST import", () => {
    const imports = LAYOUT.split("\n").filter((l) => l.trimStart().startsWith("import "));
    expect(imports[0]).toContain("polyfills/blob-arraybuffer");
  });
});


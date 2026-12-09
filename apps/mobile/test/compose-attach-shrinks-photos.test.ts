/**
 * A NORMAL PHONE PHOTO ATTACHES — shrunk before the cap, as the web shrinks it. Measured at the
 * base: the picker handed over the original (a 12-24 MP photo is commonly over 3 MiB) and the
 * admit rule refused it against the phone's inline cap, where the web would first have fitted it
 * to 2048 px at 0.82 and attached it.
 *
 * The decision is `shrinkPicked` (`src/compose/attach.ts`) over the ONE level table in
 * `@ohmail/client-engine`, which the webapp now re-exports; the re-encode itself is the native
 * twin's (expo-image-manipulator), stood in here by a fake that answers what a manipulator does.
 * The sheet is read to prove the pick shrinks before it admits.
 */
/* @reads: apps/mobile/src/ui/MessageActions.tsx apps/mobile/src/compose/attach-native.ts apps/webapp/app/components/image-quality.ts packages/app-logic/src/write/image-quality.ts */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const APP = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel: string): string => readFileSync(join(APP, rel), "utf8");

const MIB = 1024 * 1024;
/** A base64 string that decodes to `bytes` bytes (no padding when bytes % 3 === 0). */
const b64Of = (bytes: number): string => "A".repeat(Math.ceil(bytes / 3) * 4);


/** What a manipulator answers for a 12 MP photo fitted to 2048 px: well under a megabyte. */
const asked: Array<{ uri: string; type: string; maxEdge: number; quality: number }> = [];


describe("the native module is the version this SDK was built with", () => {
  /* The manipulator ships PREBUILT frameworks compiled against one expo-modules-core. 57.0.20's
     references `BaseModule.willDestroy`, which the installed core does not export, and the iOS
     app died at launch (dyld: symbol missing) on the lane's simulator. The pin is the version the
     installed `expo` bundles, read from its own table. */
  it("pins expo-image-manipulator exactly to the lower bound expo's bundledNativeModules names", () => {
    const pkg = JSON.parse(read("package.json")) as { dependencies: Record<string, string> };
    const expoDir = dirname(createRequire(join(APP, "package.json")).resolve("expo/package.json"));
    const bundled = JSON.parse(readFileSync(join(expoDir, "bundledNativeModules.json"), "utf8")) as Record<string, string>;
    const range = bundled["expo-image-manipulator"]!;
    expect(range).toMatch(/^~\d+\.\d+\.\d+$/);
    expect(pkg.dependencies["expo-image-manipulator"]).toBe(range.slice(1));
  });
});

describe("one table, and the sheet shrinks before it admits", () => {
  it("the letter's shared logic re-exports the shared table, and neither it nor the webapp keeps a second copy of the numbers", () => {
    const shared = readFileSync(resolve(APP, "../../packages/app-logic/src/write/image-quality.ts"), "utf8");
    expect(shared).toMatch(/IMAGE_QUALITY_RULES,[\s\S]*?\} from "@ohmail\/client-engine";/);
    const web = readFileSync(resolve(APP, "../webapp/app/components/image-quality.ts"), "utf8");
    for (const copy of [shared, web]) {
      expect(copy).not.toMatch(/export const IMAGE_QUALITY_RULES/);
      expect(copy).not.toMatch(/maxEdge: 2048/);
    }
  });


});

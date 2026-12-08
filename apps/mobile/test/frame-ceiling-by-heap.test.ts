/* @reads: apps/mobile/modules/ohmail-posture/android/src/main/java/app/ohmail/posture/OhmailPostureModule.kt apps/mobile/modules/ohmail-posture/ios/OhmailPostureModule.swift apps/mobile/modules/ohmail-posture/expo-module.config.json */
/**
 * THE DRAWN DOCUMENT'S CEILING IS THE PHONE'S OWN (`src/mail/frame-ceiling.ts`). Measured on one AVD with
 * one picture named N times and one non-ASCII character in the text (ASCII alone fails later): at 64 MB
 * the longest document that drew and the shortest that ran out of memory were read at each heap class,
 * and one fixed constant was past the smallest heap's failure. Each class's ceiling is held under
 * half the longest that drew at its heap, and a phone whose class cannot be read takes the floor.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { withoutComments } from "../../../scripts/lib/source-scan.mjs";

const heap = (memoryClassMb: number, lowRam = false) => ({ memoryClassMb, lowRam });
/** Per heap, the drawn lengths read on the AVD with one U+2019 in the text: the longest that drew, the first that failed. */
const MEASURED = { 64: [6_412_850, 7_023_526], 96: [10_992_920, 12_061_603], 128: [14_962_312, 15_878_329] } as const;





describe("the posture module both platforms already link carries the readers", () => {
  // One left-to-right pass (scripts/lib/source-scan.mjs): a comment-shaped string is not a comment.
  const read = (p: string): string => withoutComments(readFileSync(resolve(__dirname, p), "utf8"));
  const kotlin = read("../modules/ohmail-posture/android/src/main/java/app/ohmail/posture/OhmailPostureModule.kt");
  const swift = read("../modules/ohmail-posture/ios/OhmailPostureModule.swift");

  it("Android: ActivityManager's memory class and low-RAM flag; no manager reads as unknown", () => {
    expect(kotlin).toContain('Function("getMemoryClass") { activityManager()?.memoryClass ?: 0 }');
    expect(kotlin).toContain('Function("isLowRamDevice") { activityManager()?.isLowRamDevice ?: true }');
    expect(kotlin).toContain("getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager");
    expect(kotlin).not.toContain("getProcessMemory");
  });

  it("iOS: the process's available memory, its footprint and the device's physical memory, in bytes", () => {
    expect(swift).toContain("import os");
    expect(swift).toContain('"available": Double(os_proc_available_memory()),');
    expect(swift).toContain("task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count)");
    expect(swift).toContain("let footprint = kr == KERN_SUCCESS ? Double(info.phys_footprint) : -1");
    expect(swift).toContain('"physical": Double(ProcessInfo.processInfo.physicalMemory),');
    expect(swift).toMatch(/Function\("getProcessMemory"\) \{ \(\) -> \[String: Double\] in\s*return OhmailPostureModule\.processMemory\(\)/);
    expect(swift).not.toContain('Function("getMemoryClass")');
  });

  it("no new native module: the posture module's registration is unchanged", () => {
    const cfg = JSON.parse(readFileSync(resolve(__dirname, "../modules/ohmail-posture/expo-module.config.json"), "utf8"));
    expect(cfg.android.modules).toEqual(["app.ohmail.posture.OhmailPostureModule"]);
    expect(cfg.apple.modules).toEqual(["OhmailPostureModule"]);
  });
});

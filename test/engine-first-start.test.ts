import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { ROOT } from "./support/public-root.mjs";

it("a shipped first start opens a migrated store and falls back to the journal on damage", () => {
  const dir = mkdtempSync(join(tmpdir(), "engine-first-start-"));
  const layout = join(dir, "engine");
  const boot = () => {
    const output = execFileSync(process.execPath, ["scripts/verify-engine-boot.mjs", layout], {
      cwd: ROOT,
      encoding: "utf8",
      stdio: "pipe",
    });
    const phases = output.match(/boot_phases: (\{.*\})/);
    if (!phases) throw new Error("The engine did not report its boot phases");
    return JSON.parse(phases[1]!);
  };
  try {
    execFileSync(process.execPath, ["scripts/engine-bundle.mjs"], {
      cwd: ROOT,
      env: { ...process.env, OHMAIL_ENGINE_OUT: layout },
      stdio: "pipe",
    });
    const ready = boot();
    expect(ready.treeSyncMs).toBeGreaterThan(0);
    expect(ready.migrationsApplied).toBe(0);

    writeFileSync(join(layout, "bin", "empty-store.gz"), "damaged");
    const rebuilt = boot();
    expect(rebuilt.treeSyncMs).toBeGreaterThan(0);
    expect(rebuilt.migrationsApplied).toBeGreaterThan(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 120_000);

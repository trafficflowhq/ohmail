import { execFile } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const run = promisify(execFile);
const probe = fileURLToPath(new URL("./fixtures/store-thread-probe.mts", import.meta.url));

it("replays the journal in bulk and keeps engine turns below fifty milliseconds during a slow WAL flush and checkpoint", async () => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "ohmail-store-thread-"));
  try {
    const { stdout } = await run(
      process.execPath,
      ["--conditions=ohmail-source", "--import", "tsx", "--import", probe, probe, dir],
      { timeout: 60_000 },
    );
    const sample = JSON.parse(stdout);
    expect(sample.replay.complete).toBe(true);
    expect(sample.replay.crossings).toBeGreaterThan(0);
    expect(sample.replay.crossings).toBeLessThan(sample.replay.entries);
    expect(sample.flush.fsyncMs).toBeGreaterThanOrEqual(100);
    expect(sample.checkpoint.fsyncMs).toBeGreaterThanOrEqual(100);
    expect(Math.max(sample.flush.maxMs, sample.checkpoint.maxMs), JSON.stringify(sample)).toBeLessThan(50);
    expect(sample.recovered).toEqual([11, 22]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 90_000);

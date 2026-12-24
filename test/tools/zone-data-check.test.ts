import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, expect, it } from "vitest";

const CHECK = fileURLToPath(new URL("../../tools/zone-data-check.mjs", import.meta.url));
const folder = mkdtempSync(path.join(tmpdir(), "ohmail-zone-data-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

/** The check of the Node that runs this test against a released one that kept these clocks all through 2025. */
function against(clocks: Record<string, string>) {
  const record = path.join(folder, "released.tsv");
  const lines = Object.entries(clocks).map(([zone, offset]) => `2025-01-01 00:00 ${offset}\t${zone}`);
  writeFileSync(
    record,
    ["# a released Node, from 2025-01-01 00:00 to 2026-01-01 00:00", ...lines, ""].join("\n"),
  );
  const { status, stderr } = spawnSync(process.execPath, [CHECK, "--record", record], { encoding: "utf8" });
  return { status, stderr };
}

it("refuses a Node that keeps another clock than the released one, and names each such zone", () => {
  const { status, stderr } = against({
    "Asia/Tokyo": "+09:00",
    "America/Phoenix": "-06:00",
    "Europe/Zurich": "+01:00",
    "Nowhere/Harbor": "+01:00",
  });
  expect(status).toBe(1);
  // Zurich is right in winter and an hour off from its first summer day.
  for (const zone of ["America/Phoenix", "Europe/Zurich", "Nowhere/Harbor"]) expect(stderr).toContain(zone);
  expect(stderr).not.toContain("Asia/Tokyo");
  expect(against({ "Asia/Tokyo": "+09:00", "America/Phoenix": "-07:00" }).status).toBe(0);
});

import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const release = fileURLToPath(new URL("../scripts/release-identity.mjs", import.meta.url));

function androidBuild(app: "ohmail" | "ohcal") {
  const resolved = execFileSync(process.execPath, [release, "app", app], { encoding: "utf8" });
  return JSON.parse(resolved) as { version: string; androidVersionCode: string };
}

it("builds ohcal with the shared version and a code above the last shipped Android builds", () => {
  const mail = androidBuild("ohmail");
  const calendar = androidBuild("ohcal");
  expect(calendar.version).toBe(mail.version);
  expect(calendar.androidVersionCode).toBe(mail.androidVersionCode);
  expect(Number(calendar.androidVersionCode)).toBeGreaterThan(131);
  expect(Number(mail.androidVersionCode)).toBeGreaterThan(145);
});

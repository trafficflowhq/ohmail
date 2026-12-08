import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { expect, it } from "vitest";

const artifact = "apps/webapp/.next/example.txt";

function fixture(check: (root: string, git: (...args: string[]) => string) => void) {
  const root = mkdtempSync(join(tmpdir(), "ohmail-build-output-"));
  const git = (...args: string[]) => {
    const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
    expect(result.status, result.stderr).toBe(0);
    return result.stdout.trim();
  };
  try {
    git("init", "--quiet");
    copyFileSync(".gitignore", join(root, ".gitignore"));
    mkdirSync(join(root, dirname(artifact)), { recursive: true });
    writeFileSync(join(root, artifact), "Generated output.\n");
    check(root, git);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

it("keeps a web build out of a normal Git add", () => {
  fixture((_root, git) => {
    git("add", "-A");
    expect(git("ls-files")).toBe(".gitignore");
  });
});

it("refuses a web build even if it was force-added", () => {
  fixture((root, git) => {
    git("add", "-f", artifact);
    const checked = spawnSync(process.execPath, [resolve("tools/check.mjs"), "--root", root], {
      encoding: "utf8",
    });
    expect(checked.stderr).toContain(`REFUSED ignored path is tracked: ${artifact}`);
    expect(checked.status).toBe(1);
  });
});

it("refuses a staged web build when the Git ignore entry is missing", () => {
  fixture((root, git) => {
    writeFileSync(join(root, ".gitignore"), "");
    git("add", "-A");
    expect(git("ls-files")).toContain(artifact);
    const checked = spawnSync(process.execPath, [resolve("tools/check.mjs"), "--root", root], {
      encoding: "utf8",
    });
    expect(checked.stderr).toContain(`REFUSED generated build output is tracked: ${artifact}`);
    expect(checked.status).toBe(1);
  });
});

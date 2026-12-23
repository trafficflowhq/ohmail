import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { publicPath } from "./support/public-root.mjs";

/**
 * A DISK IMAGE THAT IS GONE IS DETACHED, WHATEVER THE LAST COMMAND SAID.
 *
 * `hdiutil detach` can fail with "couldn't eject, Resource busy" after it unmounted the volume, or while the image is about
 * to leave by itself. A round's landing was lost to a second detach that found nothing there. The real script runs
 * here against a fake hdiutil and df: each planned detach has an exit code and says what is left after it.
 * That macos-sign carries the same function is held by workflows-retry-only-infra.test.ts.
 */
const SCRIPT = publicPath("github/scripts/detach-image.sh");

/** What a detach leaves: the volume mounted, only the image attached, or nothing. */
type Left = "mounted" | "attached" | "gone";
type Try = [code: number, left: Left];

function run(tries: Try[], { force = false, start = "mounted" as Left, info = 0 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "detach-image-"));
  const bin = join(dir, "bin"), mount = join(dir, "image");
  mkdirSync(bin);
  mkdirSync(mount);
  writeFileSync(join(dir, "left"), start);
  writeFileSync(join(dir, "tries"), tries.map((t) => t.join(" ")).join("\n") + "\n");
  const fake = (name: string, body: string) => { writeFileSync(join(bin, name), `#!/usr/bin/env bash\nD=${dir}\n${body}\n`); chmodSync(join(bin, name), 0o755); };
  // The image is disk1 and the machine's own volume disk12s5: neither name may be taken for the other.
  fake("df", `dev=/dev/disk12s5; [ "$2" != "${mount}" ] || [ "$(cat "$D/left")" != mounted ] || dev=/dev/disk1s2
echo "Filesystem 512-blocks Used Available Capacity Mounted on"; echo "$dev 1 1 1 1% /x"`);
  fake("sleep", `echo "$1" >> "$D/slept"`);
  fake("hdiutil", `if [ "$1" = info ]; then
  printf '/dev/disk12\\tGUID_partition_scheme\\t\\n'
  [ "$(cat "$D/left")" = gone ] || printf '/dev/disk1\\tGUID_partition_scheme\\t\\n/dev/disk1s2\\tApple_HFS\\t\\n'
  exit ${info}
fi
echo "$*" >> "$D/calls"
n=$(wc -l < "$D/calls"); read -r code left <<< "$(sed -n "$((n))p" "$D/tries")"
echo "$left" > "$D/left"; exit "$code"`);
  const r = spawnSync("bash", [SCRIPT, mount, ...(force ? ["force"] : [])], { encoding: "utf8", env: { PATH: `${bin}:/usr/bin:/bin` }, timeout: 60_000 });
  const lines = (f: string) => (existsSync(join(dir, f)) ? readFileSync(join(dir, f), "utf8").trim().split("\n") : []);
  return { status: r.status, calls: lines("calls"), slept: lines("slept"), warnings: r.stdout.split("\n").filter((l) => l.startsWith("::warning")).length };
}

const D = "detach /dev/disk1";
const stuck: Try[] = [[16, "mounted"], [16, "mounted"], [16, "mounted"], [16, "mounted"]];

describe("detach-image.sh", () => {
  it("detaches once when nothing is in the way", () => {
    expect(run([[0, "gone"]])).toEqual({ status: 0, calls: [D], slept: [], warnings: 0 });
  });

  it("a busy detach whose image is gone a moment later is done, and is not run again", () => {
    expect(run([[16, "gone"], [1, "gone"]])).toEqual({ status: 0, calls: [D], slept: ["3"], warnings: 1 });
  });

  it("an image that is still attached is tried again by its device, although its folder is no mount any more", () => {
    expect(run([[16, "attached"], [16, "attached"], [0, "gone"]])).toEqual({ status: 0, calls: [D, D, D], slept: ["3", "6"], warnings: 2 });
  });

  it("forces the last try of an image that was only read, never of one that was written to", () => {
    expect(run([...stuck.slice(1), [0, "gone"]], { force: true })).toMatchObject({ status: 0, calls: [D, D, D, "detach -force /dev/disk1"] });
    expect(run(stuck)).toMatchObject({ status: 16, calls: [D, D, D, D] });
  });

  it("an image that never leaves fails, but for an unmounted one that was only read", () => {
    const unmounted: Try[] = stuck.map(([c]) => [c, "attached"]);
    expect(run(stuck, { force: true }).status).toBe(16);
    expect(run(unmounted, { force: true }).status).toBe(0);
    expect(run(unmounted).status).toBe(16);
  });

  it("a folder that holds no image is left alone: the machine's own disk is never named", () => {
    expect(run([[0, "gone"]], { start: "gone" })).toEqual({ status: 0, calls: [], slept: [], warnings: 0 });
  });

  it("a list that cannot be read proves nothing: it tries again", () => {
    expect(run([[16, "gone"], [0, "gone"]], { info: 1 })).toMatchObject({ status: 0, calls: [D, D] });
  });
});

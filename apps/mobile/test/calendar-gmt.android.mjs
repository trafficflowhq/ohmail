// Open Month in the English Android Calendar on a paired emulator set to GMT.
// Run with node and the emulator serial. Only the assertion result leaves the device test.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

const serial = process.argv[2];
assert.match(serial, /^emulator-\d+$/);
function read(...args) {
  return execFileSync("adb", ["-s", serial, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    timeout: 20000,
  });
}

assert.equal(read("shell", "getprop", "persist.sys.timezone").trim(), "GMT");
const tree = read("exec-out", "uiautomator", "dump", "/dev/tty");
assert.ok(tree.includes('package="app.ohcal"'), "Open the Calendar app");
const hasControl = (name) =>
  tree.includes('text="' + name + '"') || tree.includes('content-desc="' + name + '"');
assert.ok(hasControl("Month"), "Select Month in the English calendar");
assert.ok(!tree.includes("does not know its time zone"), "Calendar rejected the device GMT zone");
assert.ok(hasControl("Today"), "Month should draw its Today button in GMT");

// On a paired English phone with mail, open History in GMT, then switch the system
// to Zurich. Relaunch Mail, open History and enter a search before checking the view.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

const serial = process.argv[2];
assert.match(serial, /^emulator-\d+$/);
const tree = execFileSync("adb", ["-s", serial, "exec-out", "uiautomator", "dump", "/dev/tty"], {
  encoding: "utf8",
  stdio: ["ignore", "pipe", "ignore"],
  timeout: 20000,
});
assert.ok(tree.includes('package="app.ohmail"'), "Open Mail");
assert.ok(!tree.includes("This view did not load"), "History should not need Reload after opening a search");
assert.ok(tree.includes('text="History"'), "History should remain open");

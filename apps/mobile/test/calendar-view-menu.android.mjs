// On an English Android tablet, open the Month menu in portrait and rotate to landscape.
// Keep the accessibility tree in memory. Only the assertion result leaves the device.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

const serial = process.argv[2];
assert.match(serial, /^emulator-\d+$/);
const tree = execFileSync("adb", ["-s", serial, "exec-out", "uiautomator", "dump", "/dev/tty"], {
  encoding: "utf8",
  stdio: ["ignore", "pipe", "ignore"],
  timeout: 20000,
});
function boxes(label) {
  return [...tree.matchAll(/<node\b[^>]*>/g)]
    .map(([node]) => node)
    .filter((node) => node.includes('package="app.ohcal"') && node.includes(`text="${label}"`))
    .map((node) => node.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/)?.slice(1).map(Number))
    .filter((box) => box && box[2] > box[0] && box[3] > box[1]);
}

const [menu] = boxes("View");
assert.ok(menu && boxes("Year").length, "Open the view menu");
const trigger = boxes("Month").find((box) => box[3] <= menu[1]);
assert.ok(trigger, "Select Month before opening the menu");
assert.ok(menu[0] < trigger[2] && trigger[0] < menu[2], "The view menu should stay under Month after rotation");

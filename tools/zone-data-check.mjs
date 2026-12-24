#!/usr/bin/env node
// Do this Node's clocks agree with the ones the released server and desktop app keep? A Node carries the world's
// time zone rules of the day it was built. Stored appointments were worked out with the released rules, so a Node with
// other rules makes them stand an hour off and brings back days that were moved or called off.
//
//   node tools/zone-data-check.mjs            compares the Node that runs it with tools/zone-data.tsv
//   node tools/zone-data-check.mjs --write    writes this Node's clocks down as the released ones
//   ... --record <file>                       another record than tools/zone-data.tsv
//
// It needs nothing but the Node it runs on, so an image is checked from the inside:
//   docker run --rm -v "$PWD/tools:/tools:ro" --entrypoint node <image> /tools/zone-data-check.mjs
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const RECORD = path.join(path.dirname(fileURLToPath(import.meta.url)), "zone-data.tsv");
const MINUTE = 60_000;
const DAY = 1440 * MINUTE;
/** No zone changes its clock and back again within this. */
const STEP = 2 * DAY;
/** The years a record covers when it is written: from last year to five years ahead. */
const YEARS_AHEAD = 5;

const stamp = (ms) => new Date(ms).toISOString().slice(0, 16).replace("T", " ");
const moment = (text) => Date.parse(`${text.replace(" ", "T")}Z`);
const thisNode = `Node ${process.versions.node} (time zone data ${process.versions.tz})`;

/** A zone's clock over a span: `[from, offset]` at its start and at every change. Null for a name this Node lacks. */
function clockOf(zone, from, to) {
  let format;
  try {
    format = new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "longOffset" });
  } catch {
    return null;
  }
  const offsetAt = (ms) =>
    format
      .formatToParts(ms)
      .find((part) => part.type === "timeZoneName")
      .value.slice("GMT".length) || "+00:00";
  const clock = [[from, offsetAt(from)]];
  for (let at = from; at < to; at += STEP) {
    const before = clock.at(-1)[1];
    const after = offsetAt(at + STEP);
    if (after === before) continue;
    let [low, high] = [at, at + STEP];
    while (high - low > MINUTE) {
      const middle = low + Math.floor((high - low) / (2 * MINUTE)) * MINUTE;
      if (offsetAt(middle) === before) low = middle;
      else high = middle;
    }
    clock.push([high, after]);
  }
  return clock;
}

/** The first line names the Node and the span; every other one a clock and the zones that keep it. */
function readRecord(file) {
  const [head, ...lines] = readFileSync(file, "utf8").trimEnd().split("\n");
  const said = /^# (.+), from (.{16}) to (.{16})$/.exec(head);
  if (said === null) throw new Error(`${file} does not begin with the Node it was written by`);
  const clocks = new Map();
  for (const line of lines) {
    const [clock, zones] = line.split("\t");
    const runs = clock.split(", ").map((run) => [moment(run.slice(0, 16)), run.slice(17)]);
    for (const zone of zones.split(" ")) clocks.set(zone, runs);
  }
  return { by: said[1], from: moment(said[2]), to: moment(said[3]), clocks };
}

function writeRecord(file) {
  const year = new Date().getUTCFullYear();
  const [from, to] = [Date.UTC(year - 1, 0, 1), Date.UTC(year + YEARS_AHEAD + 1, 0, 1)];
  const known = existsSync(file) ? [...readRecord(file).clocks.keys()] : [];
  const byClock = new Map();
  for (const zone of [...new Set([...known, ...Intl.supportedValuesOf("timeZone")])].sort()) {
    const clock = clockOf(zone, from, to);
    if (clock === null) continue;
    const text = clock.map(([at, offset]) => `${stamp(at)} ${offset}`).join(", ");
    byClock.set(text, [...(byClock.get(text) ?? []), zone]);
  }
  const lines = [...byClock].map(([clock, zones]) => `${clock}\t${zones.join(" ")}`);
  writeFileSync(file, `${[`# ${thisNode}, from ${stamp(from)} to ${stamp(to)}`, ...lines].join("\n")}\n`);
  process.stdout.write(`zone-data-check: wrote the clocks of ${thisNode} to ${path.relative("", file)}\n`);
}

/** The first moment two clocks of one zone differ, with what each says then; null where they never do. */
function firstDifference(released, now) {
  const offsetAt = (clock, ms) => clock.findLast(([from]) => from <= ms)[1];
  for (const ms of [...released, ...now].map(([from]) => from).sort((a, b) => a - b)) {
    const [was, is] = [offsetAt(released, ms), offsetAt(now, ms)];
    if (was !== is) return `from ${stamp(ms)} UTC at ${is}, released ${was}`;
  }
  return null;
}

function check(file) {
  const { by, from, to, clocks } = readRecord(file);
  const differing = [];
  for (const [zone, released] of clocks) {
    const now = clockOf(zone, from, to);
    const said = now === null ? "unknown to this Node" : firstDifference(released, now);
    if (said !== null) differing.push(`  ${zone}: ${said}`);
  }
  if (differing.length === 0) {
    process.stdout.write(
      `zone-data-check: ${thisNode} keeps all ${clocks.size} zones as the released ${by} does.\n`,
    );
    return;
  }
  process.stderr.write(
    `zone-data-check: THIS NODE MUST NOT GO INTO A RELEASE. ${thisNode} keeps another clock than the released ` +
      `${by} in ${differing.length} time zone${differing.length === 1 ? "" : "s"}:\n${differing.sort().join("\n")}\n` +
      "Appointments stored so far were worked out with the released clocks. Released like this, those in the zones " +
      "above stand off by the difference, and days of a series that were moved or called off come back.\n" +
      "Stay on the released Node, or first make sure that the stored appointments of these zones are worked out " +
      "again; only then write the new clocks down, in the same change: node tools/zone-data-check.mjs --write\n" +
      "This is about the Node a release carries. To build, run and test ohmail, any Node 22 will do.\n",
  );
  process.exitCode = 1;
}

const args = process.argv.slice(2);
const named = args.indexOf("--record");
const file = named < 0 ? RECORD : path.resolve(args[named + 1]);
if (args.includes("--write")) writeRecord(file);
else check(file);

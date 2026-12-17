import { test } from "node:test";
import assert from "node:assert/strict";
import { manageTrack } from "../.github/scripts/play-track.mjs";

const notes = [{ language: "en-US", text: "Mail opens faster." }, { language: "de-DE", text: "Nachrichten öffnen schneller." }];
const current = { versionCodes: ["20"], status: "completed" };
const previous = { versionCodes: ["19"], status: "completed" };
function fixture({ internal = [current], production = [previous], other = [], bundles = [], fail = "" } = {}) {
  const calls = [];
  const tracks = { internal, production };
  const api = async (operation, method, path, data) => {
    const route = path.split("/edits")[1];
    const key = method + " " + route;
    calls.push(key);
    if (key === fail) throw Error("refused");
    if (key === "POST ") return { id: "sample" };
    if (key === "DELETE /sample" || route.includes(":commit")) return {};
    if (route === "/sample/tracks") return { tracks: [...Object.entries(tracks).map(([track, releases]) => ({ track, releases })), ...other] };
    if (route === "/sample/bundles") return { bundles };
    const track = route.split("/").at(-1);
    if (method === "PUT") tracks[track] = JSON.parse(data).releases;
    return { track, releases: tracks[track] };
  };
  return { calls, tracks, run: (mode, input = notes) => manageTrack(api, mode, "20", input) };
}
test("probe reads production then deletes its edit, even on refusal", async () => {
  for (const fail of ["", "GET /sample/tracks/production"]) {
    const f = fixture({ fail });
    if (fail) await assert.rejects(f.run("probe")); else await f.run("probe");
    assert.deepEqual(f.calls, ["POST ", "GET /sample/tracks/production", "DELETE /sample"]);
  }
});
test("full rollout uses the same notes on internal and production, without a fraction", async () => {
  const f = fixture({ production: [previous, { status: "inProgress", versionCodes: ["18"], userFraction: 0.99 }] });
  await f.run("complete");
  assert.deepEqual(f.tracks.production, [{ ...current, releaseNotes: notes }]);
  assert.deepEqual(f.tracks.internal, f.tracks.production);
  assert.equal(f.calls.filter(x => x.includes(":commit")).length, 1);
  assert.ok(f.calls.indexOf("DELETE /sample") < f.calls.indexOf("PUT /sample/tracks/production"));
  await f.run("complete");
  assert.equal(f.calls.filter(x => x.includes(":commit")).length, 1);
});
test("notes only never changes production", async () => {
  const f = fixture();
  await f.run("notes");
  assert.deepEqual(f.tracks.production, [previous]);
  assert.deepEqual(f.tracks.internal[0].releaseNotes, notes);
});
for (const opts of [
  { internal: [previous] }, { internal: [{ ...current, status: "draft" }] },
  { production: [{ ...previous, status: "halted" }] }, { production: [] },
  { production: [{ ...previous, versionCodes: ["21"] }] },
  { other: [{ track: "beta", releases: [{ ...previous, versionCodes: ["21"] }] }] },
  { bundles: [{ versionCode: 21 }] }, { fail: "DELETE /sample" },
]) test("ineligible or ambiguous release blocks all writes " + JSON.stringify(opts), async () => {
  const f = fixture(opts);
  await assert.rejects(f.run("complete"));
  assert.ok(!f.calls.some(x => x.startsWith("PUT") || x.includes(":commit")));
});
test("invalid locales, length and issue references fail before an edit", async () => {
  for (const bad of [[notes[0]], [notes[0], notes[0]], ...["a".repeat(501), "Fix #120", ""].map(text => [notes[0], { ...notes[1], text }])]) {
    const f = fixture();
    await assert.rejects(f.run("complete", bad));
    assert.deepEqual(f.calls, []);
  }
});
test("a failed production update discards the uncommitted edit", async () => {
  const f = fixture({ fail: "PUT /sample/tracks/production" });
  await assert.rejects(f.run("complete"));
  assert.equal(f.calls.at(-1), "DELETE /sample");
  assert.ok(!f.calls.some(x => x.includes(":commit")));
});

import { readFileSync, readdirSync } from "node:fs";
import { expect, it } from "vitest";
import { makeGraph, makeResolver } from "../../tools/lib/reach.mjs";

it("keeps shared browser wakes and the web scheduler out of the phone cadence", () => {
  const read = (file: string) => readFileSync(file, "utf8");
  const files = new Set<string>();
  const manifests: Record<string, object> = {};
  for (const dir of ["apps/mobile", ...readdirSync("packages").map((name) => "packages/" + name)]) {
    const entries = readdirSync(dir);
    if (!entries.includes("package.json") || !entries.includes("src")) continue;
    manifests[dir] = JSON.parse(read(dir + "/package.json"));
    for (const file of readdirSync(dir + "/src", { recursive: true })) files.add(dir + "/src/" + file);
  }
  const graph = makeGraph(makeResolver(files, manifests), read);
  const reached = graph.closure(["apps/mobile/src/net/drain-cadence.ts"]);
  expect(reached.has("packages/app-logic/src/session/change-wait.ts")).toBe(true);
  for (const name of ["shared-wake", "sync-scheduler"])
    expect(reached.has("packages/app-logic/src/session/" + name + ".ts"), name).toBe(false);
});

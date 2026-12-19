#!/usr/bin/env bash
# Run in a separate built checkout of origin/next, with an isolated test database.
# Pass the absolute path of that checkout. Only the probe is copied into it.
set -eu
root=$(git rev-parse --show-toplevel)
base=${1:?pass the built base checkout}
test "$(realpath "$base")" != "$root"
dir=scripts/perf/start-requests
mkdir -p "$base/$dir"
cp "$root/$dir/old-reads.ts" "$base/$dir/"
cd "$base"
probe=packages/api/test/capture-start.test.ts
test ! -e "$probe"
trap 'unlink packages/api/test/capture-start.test.ts' EXIT
cat > "$probe" <<'PROBE'
import { it } from "vitest";
import { writeFileSync } from "node:fs";
import { oldReads } from "../../../scripts/perf/start-requests/old-reads.js";
it("captures the old reads", async () => {
  const rows = Object.entries(await oldReads()).map(([path, bytes]) =>
    "  " + JSON.stringify(path) + ": [" + bytes.join(", ") + "]");
  writeFileSync("start-reads.json", "{\n" + rows.join(",\n") + "\n}\n");
});
PROBE
npx vitest run --hookTimeout 90000 "$probe"
cp start-reads.json "$root/$dir/"

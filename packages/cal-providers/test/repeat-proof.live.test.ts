import { twin } from "./support/night.ts";
import bench from "./support/fixtures/bench/repeat-proof.json";
import { repeats } from "./repeat-proof.live.ts";
for (const profile of ["icloud", "caldav"] as const)
  twin(
    repeats,
    profile,
    bench.cases.map((c) => c.name),
  );

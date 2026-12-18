import { twin } from "./support/night.ts";
import bench from "./support/fixtures/bench/repeat-proof.json";
import { googleRepeats } from "./google-repeat-proof.live.ts";
twin(
  googleRepeats,
  "google",
  bench.cases.map((c) => c.name),
);

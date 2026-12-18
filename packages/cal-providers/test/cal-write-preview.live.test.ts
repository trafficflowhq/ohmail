import { twin } from "./support/night.ts";
import { previewWrites } from "./cal-write-preview.live.ts";
for (const profile of ["google-preview", "icloud"] as const)
  twin(previewWrites, profile, ["writes through the preview worker"]);

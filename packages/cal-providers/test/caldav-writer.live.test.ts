import { twin } from "./support/night.ts";
import { writing } from "./caldav-writer.live.ts";
twin(writing, "caldav", [
  "one member on retry",
  "conditional update",
  "unknown property",
  "conflict",
  "partial move",
  "remove and recount",
]);

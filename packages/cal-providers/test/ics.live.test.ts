import { twin } from "./support/night.ts";
import { feeds } from "./ics.live.ts";
twin(feeds, "ics", ["holidays", "webcal holidays"]);

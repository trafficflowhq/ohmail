import { twin } from "./support/night.ts";
import { discovery } from "./caldav.live.ts";
twin(discovery, "caldav", ["discovery and writable collection", "paged events and token", "wrong password"]);
twin(discovery, "icloud", ["discovery and writable collection", "paged events and token"]);

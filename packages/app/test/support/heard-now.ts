/** What a stand-in frame's host says where the device heard everything just now: no missed check is held back. */
import { NONE } from "../../src/host/index.js";

export const heardNow = () => ({
  engine: {
    subscribe: () => () => undefined,
    freshness: () => ({ state: "current" as const, asOf: new Date(Date.now()).toISOString() }),
  },
  reads: { copyAge: NONE },
});

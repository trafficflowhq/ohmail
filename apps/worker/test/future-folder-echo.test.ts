import { expect, it } from "vitest";
import { OwnWrites } from "../src/start/folder-watch.js";

/**
 * A recorded write whose time lies in the future of the check (the clock moved back) is stale:
 * the entry is discarded and the notice is not counted as this mailbox's echo.
 */
it("forgets a write recorded after the checking time and lets the change through", () => {
  let now = 3_600_000;
  const writes = new OwnWrites(5_000, () => now);
  writes.note("Projects");
  now = 0;
  expect(writes.recent("Projects", now)).toBe(false);
  // The discarded entry stays discarded: it can never count an echo again.
  expect(writes.recent("Projects", 3_600_000)).toBe(false);
});

it("counts echoes by age as before, inclusive at the window edge", () => {
  let now = 100;
  const writes = new OwnWrites(5_000, () => now);
  writes.note("Projects");
  expect([writes.recent("Projects", 100), writes.recent("Projects", 5_100), writes.recent("Projects", 5_101)])
    .toEqual([true, true, false]);
});
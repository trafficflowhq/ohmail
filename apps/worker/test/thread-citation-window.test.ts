import { expect, it } from "vitest";
import { makeTestDb } from "@trafficflow/db/testing";
import { checkCitationWindow } from "./_thread-citation-window.js";

// The desktop's store. PostgreSQL asks the same of itself in thread-anchor.pg.test.ts.
it("agrees with the full hub guard at every citation seek", async () => {
  expect.hasAssertions();
  await checkCitationWindow(await makeTestDb());
});

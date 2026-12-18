import { expect, it } from "vitest";
import base from "../../../scripts/perf/start-requests/start-reads.json" with { type: "json" };
import { oldReads } from "../../../scripts/perf/start-requests/old-reads.js";

it("keeps each old start response byte-identical to the captured base including its headers", async () => {
  expect(await oldReads()).toEqual(base);
});

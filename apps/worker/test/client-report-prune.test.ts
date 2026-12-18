import { expect, it } from "vitest";
import { makeTestDb } from "@trafficflow/db/testing";
import { clientReports, dailyClientReports } from "@trafficflow/db/cloud";
import { silentLogger } from "@trafficflow/core";
import { clientReportPrunePass } from "../src/client-report-prune.js";

it("prunes only expired counters and reads daily totals", async () => {
  const db = await makeTestDb();
  const now = new Date(20000 * 86400000);
  for (const days of [34, 36])
    await db.insert(clientReports).values({
      bucket: new Date(+now - days * 86400000),
      app: "ohmail",
      surface: "web",
      lang: "en",
      version: "2.1.35",
      os: "linux",
      kind: "start",
      code: "cold",
      screen: "ohbox",
      timing: "",
      count: 1,
    });
  expect(await clientReportPrunePass(db, now, silentLogger)).toBe(1);
  expect((await db.select().from(clientReports)).map((row) => +row.bucket)).toEqual([+now - 34 * 86400000]);
  expect(await dailyClientReports(db)).toMatchObject([{ count: 1, kind: "start" }]);
});

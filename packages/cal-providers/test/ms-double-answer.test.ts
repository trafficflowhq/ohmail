import assert from "node:assert/strict";
import { afterAll, describe, it } from "vitest";
import { Secret } from "./support/calendar-test-accounts.ts";
import { MsDoubleClient } from "./support/ms-double-client.ts";
// @ts-expect-error a plain module
import { startMsDouble } from "./support/ms-double.mjs";

const WINDOW = { startDateTime: "2026-12-01T00:00:00Z", endDateTime: "2028-01-01T00:00:00Z" };
const seedPath = new URL("./support/ms-answer-seed.json", import.meta.url).pathname;
const double = await startMsDouble({ port: 0, seedPath });
const ms = new MsDoubleClient({ base: double.base, token: new Secret(double.token) });

afterAll(() => double.close());

describe("the Microsoft double: recurring invitation answers", () => {
  it("keeps an occurrence answer and a later series answer through sync and reload", async () => {
    const full = await ms.graph("GET", "/me/calendars/cal-calendar/calendarView/delta", { query: WINDOW });
    assert.equal(full.status, 200);
    const deltaLink = full.json["@odata.deltaLink"] as string;
    const instances = await ms.graph("GET", "/me/events/evt-every-eight/instances", { query: WINDOW });
    assert.equal(instances.status, 200);
    const occurrence = (instances.json.value as Array<Record<string, any>>).find(
      (event) => event.id === "evt-every-eight.2026-12-08",
    );
    assert.ok(occurrence);
    assert.equal(
      (occurrence.attendees as Array<Record<string, any>>)[0]!.status.response,
      "tentativelyAccepted",
    );

    const one = await ms.graph("POST", "/me/events/evt-every-eight.2026-12-08/accept", {
      body: { sendResponse: true },
    });
    assert.deepEqual([one.status, one.json], [202, {}]);
    const reloadedOccurrence = await ms.graph("GET", "/me/events/evt-every-eight.2026-12-08");
    assert.deepEqual(
      [
        (reloadedOccurrence.json.responseStatus as Record<string, any>).response,
        (reloadedOccurrence.json.attendees as Array<Record<string, any>>)[0]!.status.response,
      ],
      ["accepted", "accepted"],
    );
    const afterOccurrence = await ms.graph("GET", deltaLink);
    assert.equal(afterOccurrence.status, 200);
    assert.ok(
      (afterOccurrence.json.value as Array<Record<string, any>>).some(
        (event) => event.id === "evt-every-eight.2026-12-08",
      ),
    );

    const series = await ms.graph("POST", "/me/events/evt-every-eight/tentativelyAccept", {
      body: { sendResponse: true },
    });
    assert.deepEqual([series.status, series.json], [202, {}]);
    const reloadedSeries = await ms.graph("GET", "/me/events/evt-every-eight");
    const reloadedAgain = await ms.graph("GET", "/me/events/evt-every-eight.2027-02-02");
    assert.equal((reloadedSeries.json.responseStatus as Record<string, any>).response, "tentativelyAccepted");
    assert.equal((reloadedAgain.json.responseStatus as Record<string, any>).response, "tentativelyAccepted");
    const afterSeries = await ms.graph("GET", afterOccurrence.json["@odata.deltaLink"] as string);
    assert.equal(afterSeries.status, 200);
    const finalOccurrence = await ms.graph("GET", "/me/events/evt-every-eight.2026-12-08");
    assert.equal((finalOccurrence.json.responseStatus as Record<string, any>).response, "accepted");
  });
});

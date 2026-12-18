import { intlZones } from "@ohmail/cal-core";
import { expect } from "vitest";
import { convertEvent } from "../src/google/convert.js";
import { bodyOf } from "../src/google/writer.js";
import { GoogleTestClient, type GoogleJson } from "./support/google-test-client.ts";
import { checkAgreement, recordProof } from "./support/proof-record.ts";
import { suite } from "./support/night.ts";
import {
  PROOF_CASES,
  sha256,
  googleCoreDays,
  googleServerDays,
  serverDays,
  type GoogleRecordedCase,
} from "./support/repeat-proof.ts";

const zones = intlZones();
const convert = (raw: unknown) => {
  const one = convertEvent(raw, zones, Date.now());
  return one.kind === "item" && one.item.kind === "upsert" ? one.item.event : null;
};
export const googleRepeats = suite("google-repeat-proof", (n) => {
  const recorded: GoogleRecordedCase[] = [];
  if (!n.fixture)
    n.record = () => {
      recordProof(
        {
          server: "google",
          how: "Inserted without guests or updates, master and instances read back over the case window, then removed.",
          cases: recorded,
        },
        process.env,
        undefined,
        n.accounts,
      );
    };
  let calendar: string;
  let g: GoogleTestClient;
  const client = (mark: string) =>
    new GoogleTestClient({ accounts: n.accounts, benchId: "repeat-" + mark, fetch: n.stop.fetch });
  const clean = async (mark: string) => {
    const old = client(mark);
    const marked = await old.listMarked(calendar);
    expect(marked.status).toBe(200);
    for (const event of marked.items) {
      if (typeof event.id !== "string") throw Error();
      expect([200, 204, 410]).toContain(await old.deleteEvent(calendar, event.id, { sendUpdates: "none" }));
    }
    if (marked.items.length) {
      const left = await old.listMarked(calendar);
      expect([left.status, left.items.length]).toEqual([200, 0]);
    }
  };
  return Object.fromEntries(
    PROOF_CASES.map((pc, index) => [
      pc.name,
      async () => {
        const body = bodyOf(pc.draft, true);
        if (body === "field_unwritable") throw Error("writer refused");
        expect(body.attendees).toEqual([]);
        let master: GoogleRecordedCase["master"];
        let days: unknown[];
        if (n.fixture) {
          const sample = (await import("./support/fixtures/bench/repeat-proof.json")).default.cases[index];
          master = { start: body.start, end: body.end, recurrence: body.recurrence };
          days = serverDays(pc, sample.server).map((day) =>
            day.length === 10 ? { date: day } : { dateTime: day },
          );
        } else {
          if (!g) {
            calendar = await client("probe").writableCalendar();
            g = client(await n.ledger.begin(clean));
          }
          const made = await g.insertEvent(calendar, body as GoogleJson, { sendUpdates: "none" });
          if (made.status !== 200 || typeof made.json.id !== "string") {
            n.stop.reason = "unknown";
            throw Error();
          }
          const id = made.json.id;
          const kept = await g.getEvent(calendar, id);
          expect(kept.status).toBe(200);
          master = { start: kept.json.start, end: kept.json.end, recurrence: kept.json.recurrence };
          const instances = await g.instances(calendar, id, {
            timeMin: new Date(pc.window.startMs).toISOString(),
            timeMax: new Date(pc.window.endMs).toISOString(),
          });
          expect(instances.status).toBe(200);
          days = instances.items.map((i) => i.start);
          recorded.push({
            name: pc.name,
            shape: pc.shape,
            written: sha256(JSON.stringify(body)),
            insert: made.status,
            status: instances.status,
            master,
            days,
          });
          expect([200, 204]).toContain(await g.deleteEvent(calendar, id, { sendUpdates: "none" }));
        }
        const actual = googleServerDays(pc, days);
        expect(actual.length).toBeGreaterThan(0);
        expect(Array.isArray(master.recurrence) && master.recurrence.length > 0).toBe(true);
        if (pc.shape !== null)
          checkAgreement(
            n,
            pc.shape,
            JSON.stringify(actual) === JSON.stringify(googleCoreDays(pc, master, convert)),
          );
      },
    ]),
  );
});

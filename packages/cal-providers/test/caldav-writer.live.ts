import { randomBytes } from "node:crypto";
import { wall, zoned } from "@ohmail/cal-core";
import { expect } from "vitest";
import type { WriteAnswer, WriteTarget } from "../src/port.js";
import { suite } from "./support/night.ts";
import { openDav } from "./support/night-dav.ts";

const word = (r: WriteAnswer) => (r.ok ? "ok" : r.reason);
const target = (r: WriteAnswer): WriteTarget => {
  const i = r.ok ? r.items.find((i) => i.kind === "upsert") : undefined;
  expect(i?.kind).toBe("upsert");
  if (!i || i.kind !== "upsert") throw Error();
  return { id: i.id, text: i.text, version: i.version, occurrence: null };
};
export const writing = suite("caldav-writer", (n) => {
  let dav: Awaited<ReturnType<typeof openDav>>;
  let original: WriteTarget, current: WriteTarget;
  let before: number;
  const read = async (index = 0) => {
    const r = await dav.reader.readChanges(
      dav.connection,
      dav.ids[index],
      null,
      { limit: 250, cursor: null, window: null },
      dav.signal,
    );
    if (!r.ok) throw Error("read refused");
    return r.value.items.filter((i) => i.kind === "upsert");
  };
  const count = async (index = 0) => new Set((await read(index)).map((i) => i.id)).size;
  const change = (t: WriteTarget, summary: string) =>
    dav.writer.change(dav.connection, dav.ids[0], t, { summary }, dav.signal);
  const remove = (t: WriteTarget, index = 0) =>
    dav.writer.remove(dav.connection, dav.ids[index], t, dav.signal);
  const create = (index: number, key: { hex: string }) =>
    dav.writer.create(
      dav.connection,
      dav.ids[index],
      {
        key,
        event: {
          start: zoned(wall(2026, 11, 26, 9), "Europe/Zurich"),
          end: zoned(wall(2026, 11, 26, 10), "Europe/Zurich"),
          summary: index === 0 ? "Pottery trial" : "Pottery glazing",
          description: null,
          location: null,
          url: null,
          busy: true,
          private: false,
          rule: null,
          organizer: null,
          attendees: [],
          alarms: [],
        },
      },
      dav.signal,
    );
  const key = { hex: randomBytes(16).toString("hex") };
  return {
    "one member on retry": async () => {
      dav = await openDav(n, true);
      before = await count();
      const first = await create(0, key);
      const again = await create(0, key);
      expect([word(first), word(again), (await count()) - before]).toEqual(["ok", "ok", 1]);
      original = target(first);
      expect(original.id === target(again).id).toBe(true);
    },
    "conditional update": async () => {
      const { connection: c, deps, signal } = dav;
      if (c.credential.kind !== "basic" || !original.text || !original.version) throw Error();
      const r = await deps.http.request(original.id, {
        method: "PUT",
        headers: { "content-type": "text/calendar" },
        precondition: { kind: "unchanged", tag: original.version },
        body: original.text.replace("END:VEVENT", "X-KILN:kept\r\nEND:VEVENT"),
        signal,
        validators: null,
        auth: {
          credential: c.credential,
          tlsOnly: false,
          admits: (hop) => hop.origin === new URL(original.id).origin,
        },
      });
      expect(r.arrived && [200, 201, 204].includes(r.status)).toBe(true);
      const found = (await read()).find((i) => i.id === original.id);
      if (!found) throw Error();
      original = { ...original, text: found.text, version: found.version };
      const changed = await change(original, "Pottery glazing");
      expect(word(changed)).toBe("ok");
      current = target(changed);
      expect(current.version !== original.version).toBe(true);
    },
    "unknown property": async () => {
      const kept = (await read()).find((i) => i.id === current.id);
      expect(kept?.text?.includes("X-KILN:kept") && kept.event.summary === "Pottery glazing").toBe(true);
    },
    conflict: async () => {
      expect(word(await change(original, "Discarded"))).toBe("version_stale");
      expect((await read()).some((i) => i.id === current.id && i.version === current.version)).toBe(true);
    },
    "partial move": async () => {
      // Copy succeeds, then a concurrent edit prevents the source deletion.
      const copy = target(await create(1, key));
      expect((await read(1)).some((i) => i.id === copy.id && i.event.summary === "Pottery glazing")).toBe(
        true,
      );
      const previous = current;
      current = target(await change(current, "Updated at source"));
      expect(word(await remove({ ...previous, moving: true }))).toBe("version_stale");
      expect([await count(), await count(1)]).toEqual([before + 1, 1]);
      expect(target(await create(1, key)).id === copy.id).toBe(true);
      expect(await count(1)).toBe(1);
      expect(word(await remove(copy, 1))).toBe("ok");
    },
    "remove and recount": async () => {
      expect([word(await remove(current)), await count(), await count(1)]).toEqual(["ok", before, 0]);
    },
  };
});

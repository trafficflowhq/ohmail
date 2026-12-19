import { instant, intlZones, MAX_LINE_CHARS, plainDate, wall, zoned } from "@ohmail/cal-core";
import { afterEach, expect, it } from "vitest";
import { makeReader, makeWriter, microsoftHosts } from "../src/microsoft/index.js";
import type { Connection, EventDraft, WriteAnswer } from "../src/port.js";
import { fixedHostRequest, type HttpPort } from "../src/request/index.js";
// @ts-expect-error plain module
import { startMsDouble } from "./support/ms-double.mjs";

const signal = new AbortController().signal;
const notes = "A full set of instructions. ".repeat(18) + "End.";
const id = "evt-glaze-firing";
const closes: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of closes.splice(0)) await close();
});

async function bench(
  fields: Record<string, unknown> = {},
  fixes = true,
  exchange: { pagesKeepMarkup?: boolean } | null = null,
) {
  const server = await startMsDouble({
    port: 0,
    exchange,
    prepare(seed: { events: Record<string, unknown>[] }) {
      const held = seed.events.find((e) => e.id === id)!;
      seed.events = [{ ...held, ...fields }];
    },
  });
  closes.push(server.close);
  const c: Connection = {
    provider: "microsoft",
    start: null,
    credential: { kind: "bearer", accessToken: async () => ({ ok: true, token: server.token }) },
  };
  // As the worker names a calendar: by its id alone. Graph's list of calendars carries no zone.
  const cal = { id: "cal-studio" };
  const real = fixedHostRequest(microsoftHosts(server.base), {
    writes: true,
    policy: { kind: "own-network" },
    resolver: { resolve: async () => [] },
  });
  const observed: Record<string, unknown>[] = [];
  const bodies: Record<string, unknown>[] = [];
  /** Every request as method and body preference, in order. */
  const calls: string[] = [];
  /** The next answer to this method is lost after the double carried the request out, or never asked and answered 503. */
  const faults: { lose: string | null; unavailable: string | null } = { lose: null, unavailable: null };
  const http: HttpPort = {
    async request(url, o) {
      if (o.body) bodies.push(JSON.parse(o.body));
      if (!url.includes("calendarView"))
        calls.push(o.method + (o.headers.prefer ? " " + o.headers.prefer : ""));
      if (faults.unavailable === o.method) {
        faults.unavailable = null;
        return {
          arrived: true,
          status: 503,
          header: () => null,
          body: new Uint8Array(),
          location: null,
          url,
          hops: 0,
        };
      }
      const result = await real.request(url, o);
      if (faults.lose === o.method) {
        faults.lose = null;
        return { arrived: false, reason: "timeout" };
      }
      if (result.arrived && url.includes("calendarView"))
        observed.push(...JSON.parse(new TextDecoder().decode(result.body)).value);
      return result;
    },
  };
  const deps = {
    http,
    graphBase: server.base,
    fixes,
    zones: intlZones(),
    clock: { now: () => Date.UTC(2026, 10, 15) },
  };
  const reader = makeReader(deps);
  async function read(wanted = id) {
    const page = await reader.readChanges(
      c,
      cal,
      null,
      {
        limit: 50,
        cursor: null,
        window: { start: instant(Date.UTC(2026, 10, 1)), end: instant(Date.UTC(2026, 11, 1)) },
      },
      signal,
    );
    if (!page.ok) throw new Error(page.reason);
    const item = page.value.items.find((i) => i.kind === "upsert" && i.id === wanted);
    if (item?.kind !== "upsert") throw new Error("missing event");
    return { ...item, occurrence: null };
  }
  return { writer: makeWriter(deps), c, cal, read, bodies, observed, calls, faults, http };
}

/** The event as the drain hands it to the writer for a change of its notes: with the notes the store holds. */
const held = <T extends { event: { description: string | null } }>(
  item: T,
  storedNotes = item.event.description,
) => ({
  ...item,
  storedNotes,
});
const TEXT = 'outlook.body-content-type="text"';

const paragraphs = (text: string) => ({
  body: { contentType: "html", content: "<p>" + text + "</p>" },
  bodyPreview: text.slice(0, 255),
});
const html = paragraphs(notes);
/** A body as Graph's "Create event" example answers it: nothing but the page's frame around the words. */
const framed = {
  body: {
    contentType: "html",
    content:
      '<html>\r\n<head>\r\n<meta http-equiv="Content-Type" content="text/html; charset=utf-8">\r\n</head>\r\n<body>\r\nDoes late morning work for you?\r\n</body>\r\n</html>\r\n',
  },
  bodyPreview: "Does late morning work for you?",
};

it("reads Outlook notes beyond the preview and edits them where nothing but paragraphs is replaced", async () => {
  const b = await bench(html, true, {});
  const before = await b.read();
  expect.soft(before.event.description).toBe(notes);
  const updated = notes + " Added text.";
  const answer = await b.writer.change(b.c, b.cal, held(before), { description: updated }, signal);
  expect.soft(answer).toMatchObject({ ok: true, written: true });
  // The body as it is, the same body as text, the write, and the text read back: never the PATCH answer.
  expect(b.calls).toEqual(["GET", "GET " + TEXT, "PATCH", "GET " + TEXT]);
  expect(b.bodies).toEqual([{ body: { contentType: "text", content: updated } }]);
  // Exchange answers the PATCH in markup, whose preview is cut at 255 characters: what is kept is the whole text.
  expect(answer.ok && answer.items[0]?.kind === "upsert" && answer.items[0].event.description).toBe(updated);
  expect((await b.read()).event.description).toBe(updated);
});

it("edits notes a second time: a body Exchange converted from our text is still nothing but text", async () => {
  const b = await bench(framed, true, {});
  const first = await b.writer.change(
    b.c,
    b.cal,
    held(await b.read()),
    { description: "Cone 6\nBring gloves" },
    signal,
  );
  expect(first).toMatchObject({ ok: true });
  const again = await b.read();
  expect(again.event.description).toBe("Cone 6\nBring gloves");
  const second = await b.writer.change(b.c, b.cal, held(again), { description: "Cone 6" }, signal);
  expect(second).toMatchObject({ ok: true });
  expect((await b.read()).event.description).toBe("Cone 6");
  expect(b.bodies).toHaveLength(2);
});

it("adds notes to an Outlook event that has none", async () => {
  const b = await bench({ body: { contentType: "html", content: "" }, bodyPreview: "" }, true, {});
  const before = await b.read();
  expect(before.event.description).toBeNull();
  expect(
    await b.writer.change(b.c, b.cal, held(before), { description: "Bring gloves" }, signal),
  ).toMatchObject({
    ok: true,
  });
  expect((await b.read()).event.description).toBe("Bring gloves");
});

it("refuses notes while the store holds only the preview, and sends nothing", async () => {
  const b = await bench(html, true, {});
  const before = await b.read();
  const preview = notes.slice(0, 255);
  expect(
    await b.writer.change(
      b.c,
      b.cal,
      held(before, preview),
      { description: preview + " Added text." },
      signal,
    ),
  ).toMatchObject({ ok: false, reason: "field_unwritable" });
  // Notes the drain did not hand in are no notes to compare with.
  expect(await b.writer.change(b.c, b.cal, before, { description: "Short" }, signal)).toMatchObject({
    ok: false,
    reason: "field_unwritable",
  });
  expect(b.bodies).toEqual([]);
});

it("refuses notes where the pages of a reading still come in markup: the store then holds the preview", async () => {
  const b = await bench(html, true, { pagesKeepMarkup: true });
  const before = await b.read();
  expect(before.event.description).toBe(notes.slice(0, 255));
  expect(
    await b.writer.change(
      b.c,
      b.cal,
      held(before),
      { description: before.event.description + " Added." },
      signal,
    ),
  ).toMatchObject({ ok: false, reason: "field_unwritable" });
  expect(b.bodies).toEqual([]);
});

it("leaves notes alone when Graph answers the text preference in markup", async () => {
  const b = await bench({ ...html, body: { ...html.body, keepMarkup: true } }, true, {});
  const before = await b.read();
  expect(await b.writer.change(b.c, b.cal, held(before), { description: "Short" }, signal)).toMatchObject({
    ok: false,
    reason: "field_unwritable",
  });
  expect(b.bodies).toEqual([]);
});

it.each([
  ["a link", '<p>See <a href="https://pottery.example/kiln">the kiln sheet</a></p>'],
  ["bold words", "<p>Bring <b>gloves</b></p>"],
  ["a colour", '<div style="color:#c00">Hot</div>'],
  ["a class", '<p class="note">Hot</p>'],
  ["a picture", '<p>Plan</p><img src="cid:plan.png">'],
  ["a table", "<table><tr><td>Cone</td><td>6</td></tr></table>"],
  ["a list", "<ul><li>Bisque</li></ul>"],
  ["a style sheet", "<html><head><style>p{margin:0}</style></head><body><p>Plain</p></body></html>"],
  ["a comment", "<p>Text</p><!-- kept by Outlook -->"],
  ["a tag of an office program", "<p>Text<o:p></o:p></p>"],
  ["a tag that never ends", "<p>Text</p><p"],
])("refuses notes on a body with %s as today, and sends nothing", async (_what, content) => {
  const b = await bench({ body: { contentType: "html", content }, bodyPreview: "Preview" }, true, {});
  const before = await b.read();
  expect(await b.writer.change(b.c, b.cal, held(before), { description: "Short" }, signal)).toMatchObject({
    ok: false,
    reason: "field_unwritable",
  });
  expect(b.bodies).toEqual([]);
});

it.each([
  ["an online meeting", { isOnlineMeeting: true }],
  ["a meeting's join record", { onlineMeeting: { joinUrl: "https://meet.example/join/1" } }],
  ["attachments", { hasAttachments: true }],
  [
    "a join block in the text",
    { body: { contentType: "text", content: "Join: https://teams.microsoft.com/l/meetup-join/19" } },
  ],
])("never replaces the body of an event with %s", async (_what, fields) => {
  const b = await bench({ ...framed, ...fields }, true, {});
  const before = await b.read();
  expect(await b.writer.change(b.c, b.cal, held(before), { description: "Short" }, signal)).toMatchObject({
    ok: false,
    reason: "field_unwritable",
  });
  // Its title is still changed: only the body is left alone.
  expect(await b.writer.change(b.c, b.cal, held(before), { summary: "Renamed" }, signal)).toMatchObject({
    ok: true,
  });
  expect(b.bodies).toEqual([{ subject: "Renamed" }]);
});

it("refuses notes as changed elsewhere when the event moved on since the store read it", async () => {
  const b = await bench(framed, true, {});
  const before = await b.read();
  expect(await b.writer.change(b.c, b.cal, before, { summary: "Renamed elsewhere" }, signal)).toMatchObject({
    ok: true,
  });
  expect(await b.writer.change(b.c, b.cal, held(before), { description: "Short" }, signal)).toMatchObject({
    ok: false,
    reason: "version_stale",
  });
  expect(b.bodies).toEqual([{ subject: "Renamed elsewhere" }]);
});

it("settles a notes edit whose answer was lost, without writing twice", async () => {
  const b = await bench(framed, true, {});
  const before = held(await b.read());
  b.faults.lose = "PATCH";
  expect(await b.writer.change(b.c, b.cal, before, { description: "Bring gloves" }, signal)).toMatchObject({
    ok: false,
    reason: "timeout",
  });
  const again = await b.writer.change(b.c, b.cal, before, { description: "Bring gloves" }, signal);
  expect(again).toMatchObject({ ok: true });
  expect(again.ok && again.items[0]?.kind === "upsert" && again.items[0].event.description).toBe(
    "Bring gloves",
  );
  expect(b.bodies).toHaveLength(1);
});

it("does not keep the PATCH answer when the text cannot be read back: the next attempt settles it", async () => {
  const b = await bench(framed, true, {});
  const before = held(await b.read());
  const sent = b.http.request.bind(b.http);
  let gets = 0;
  b.http.request = (url, o) => {
    // The third GET is the read back after the PATCH.
    if (o.method === "GET" && !url.includes("calendarView") && ++gets === 3) b.faults.unavailable = "GET";
    return sent(url, o);
  };
  const first = await b.writer.change(b.c, b.cal, before, { description: notes }, signal);
  expect(first).toMatchObject({ ok: false, reason: "unavailable" });
  const again = await b.writer.change(b.c, b.cal, before, { description: notes }, signal);
  expect(again.ok && again.items[0]?.kind === "upsert" && again.items[0].event.description).toBe(notes);
  expect(b.bodies).toHaveLength(1);
});

it("keeps an event whose text is longer than notes may be, read by its preview as before", async () => {
  const long = {
    body: { contentType: "text", content: "w".repeat(MAX_LINE_CHARS + 1) },
    bodyPreview: "The first words",
  };
  const b = await bench(long, true, {});
  const before = await b.read();
  expect(before.event.description).toBe("The first words");
  // And its notes stay as they are: the store does not hold the whole of them.
  expect(await b.writer.change(b.c, b.cal, held(before), { description: "Short" }, signal)).toMatchObject({
    ok: false,
    reason: "field_unwritable",
  });
  expect(b.bodies).toEqual([]);
});

it("with the fixes off asks once and refuses notes on markup, as before", async () => {
  const b = await bench(framed, false, {});
  const before = await b.read();
  expect(before.event.description).toBe("Does late morning work for you?");
  expect(await b.writer.change(b.c, b.cal, held(before), { description: "Short" }, signal)).toMatchObject({
    ok: false,
    reason: "field_unwritable",
  });
  expect(b.calls).toEqual(["GET"]);
});

it.each([
  ["sensitivity", "personal"],
  ["sensitivity", "confidential"],
  ["showAs", "oof"],
  ["showAs", "tentative"],
  ["showAs", "workingElsewhere"],
] as const)("keeps %s %s when a title edit repeats the boolean", async (field, value) => {
  const b = await bench({ [field]: value });
  const flag = field === "sensitivity" ? "private" : "busy";
  const before = await b.read();
  const result = await b.writer.change(b.c, b.cal, before, { summary: "Updated", [flag]: true }, signal);
  expect(result.ok).toBe(true);
  expect(b.bodies).toEqual([{ subject: "Updated" }]);
  const after = await b.read();
  expect(after.event.summary).toBe("Updated");
  expect(b.observed.at(-1)?.[field]).toBe(value);
  expect((await b.writer.change(b.c, b.cal, after, { [flag]: false }, signal)).ok).toBe(true);
  await b.read();
  expect(b.observed.at(-1)?.[field]).toBe(field === "sensitivity" ? "normal" : "free");
});

it.each([
  ["private", "sensitivity", "private"],
  ["busy", "showAs", "free"],
] as const)(
  "settles a %s toggle whose answer was lost as done, without writing twice",
  async (flag, field, sent) => {
    const b = await bench(flag === "busy" ? { showAs: "busy" } : {});
    const before = await b.read();
    const wanted = flag === "private";
    b.faults.lose = "PATCH";
    expect(await b.writer.change(b.c, b.cal, before, { [flag]: wanted }, signal)).toMatchObject({
      ok: false,
      reason: "timeout",
    });
    // The retry goes under the version the write was recorded with, as the drain sends it again.
    const again = await b.writer.change(b.c, b.cal, before, { [flag]: wanted }, signal);
    expect(again).toMatchObject({ ok: true });
    expect(again.ok && again.items[0]?.kind === "upsert" && again.items[0].version).not.toBe(before.version);
    expect(b.bodies).toEqual([{ [field]: sent }]);
    expect(b.calls).toEqual(["GET", "PATCH", "GET"]);
    await b.read();
    expect(b.observed.at(-1)?.[field]).toBe(sent);
  },
);

it("still reads a toggle as changed elsewhere where the event moved on without it, and sends nothing", async () => {
  const b = await bench();
  const before = await b.read();
  // Somebody else renames the event: its version moves, and it is not private.
  expect((await b.writer.change(b.c, b.cal, before, { summary: "Renamed elsewhere" }, signal)).ok).toBe(true);
  b.bodies.length = 0;
  expect(await b.writer.change(b.c, b.cal, before, { private: true }, signal)).toMatchObject({
    ok: false,
    reason: "version_stale",
  });
  expect(b.bodies).toEqual([]);
});

it("with the fixes off a toggle retried after a lost answer settles as before: by Graph's refusal and one read", async () => {
  const b = await bench({}, false);
  const before = await b.read();
  b.faults.lose = "PATCH";
  expect(await b.writer.change(b.c, b.cal, before, { private: true }, signal)).toMatchObject({
    ok: false,
    reason: "timeout",
  });
  expect(await b.writer.change(b.c, b.cal, before, { private: true }, signal)).toMatchObject({ ok: true });
  expect(b.calls).toEqual(["PATCH", "PATCH", "GET"]);
});

for (const zone of ["Asia/Tokyo", "America/Los_Angeles"]) {
  const day = (d: number) => plainDate(2026, 11, d);
  const first = day(19);
  const second = day(20);
  const timed = { start: zoned(wall(2026, 11, 19, 9), zone), end: zoned(wall(2026, 11, 19, 10), zone) };
  const clock = (d: number, h: number) => new Date(Date.UTC(2026, 10, d, h)).toISOString().slice(0, 19);
  /** The seeded event held on this clock, as Outlook holds an event made there. */
  const there = {
    start: { dateTime: clock(19, 9), timeZone: zone },
    end: { dateTime: clock(19, 10), timeZone: zone },
  };
  const midnight = (d: number, timeZone = zone) => ({ dateTime: clock(d, 0), timeZone });
  const createdId = (a: WriteAnswer) => {
    if (!a.ok || a.items[0]?.kind !== "upsert") throw new Error("missing new event");
    return a.items[0].id;
  };
  /** The event as the drain hands it to the writer where a timed event becomes whole days: with the clock the store holds for it. */
  const onItsClock = async (b: Awaited<ReturnType<typeof bench>>) => {
    const item = await b.read();
    if (item.event.start.kind !== "zoned") throw new Error("the seeded event is not on a clock of its own");
    return { ...item, originalZone: item.event.start.tzid };
  };
  it(
    "tells a timed event made a whole day from midnight to midnight on its own clock in " + zone,
    async () => {
      const b = await bench(there);
      const result = await b.writer.change(
        b.c,
        b.cal,
        await onItsClock(b),
        { start: first, end: second },
        signal,
      );
      expect(result.ok).toBe(true);
      expect(b.bodies[0]).toEqual({ isAllDay: true, start: midnight(19), end: midnight(20) });
      expect((await b.read()).event).toMatchObject({ start: first, end: second });
    },
  );
  it("keeps an exclusive three-day end where a timed event becomes whole days in " + zone, async () => {
    const b = await bench(there);
    const result = await b.writer.change(
      b.c,
      b.cal,
      await onItsClock(b),
      { start: first, end: day(22) },
      signal,
    );
    expect(result.ok).toBe(true);
    expect(b.bodies[0]).toEqual({ isAllDay: true, start: midnight(19), end: midnight(22) });
    expect((await b.read()).event).toMatchObject({ start: first, end: day(22) });
  });
  it(
    "tells the same change in UTC, as before, with the fixes off or where no clock is handed in, in " + zone,
    async () => {
      const off = await bench(there, false);
      expect(
        (
          await off.writer.change(
            off.c,
            off.cal,
            await onItsClock(off),
            { start: first, end: second },
            signal,
          )
        ).ok,
      ).toBe(true);
      expect(off.bodies[0]).toEqual({ isAllDay: true, start: midnight(19, "UTC"), end: midnight(20, "UTC") });
      const b = await bench(there);
      expect(
        (await b.writer.change(b.c, b.cal, await b.read(), { start: first, end: second }, signal)).ok,
      ).toBe(true);
      expect(b.bodies[0]).toEqual({ isAllDay: true, start: midnight(19, "UTC"), end: midnight(20, "UTC") });
    },
  );
  it("makes a new whole-day event in UTC, as before, and changes it back to timed in " + zone, async () => {
    const b = await bench(there);
    const event: EventDraft = {
      start: first,
      end: second,
      summary: "Day",
      description: null,
      location: null,
      url: null,
      busy: true,
      private: false,
      rule: null,
      organizer: null,
      attendees: [],
      alarms: [],
    };
    const newId = createdId(
      await b.writer.create(b.c, b.cal, { key: { hex: "d".repeat(32) }, event }, signal),
    );
    // No clock is known for a new whole day: the worker knows no zone of an Outlook calendar.
    expect(b.bodies[0]).toMatchObject({
      isAllDay: true,
      start: midnight(19, "UTC"),
      end: midnight(20, "UTC"),
    });
    const result = await b.writer.change(b.c, b.cal, await b.read(newId), timed, signal);
    expect(result.ok).toBe(true);
    expect(b.bodies[1]).toMatchObject({ isAllDay: false });
    expect((await b.read(newId)).event).toMatchObject(timed);
  });
}

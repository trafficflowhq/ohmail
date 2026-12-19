import { instant, parseRRule, wall, zoned, floating } from "@ohmail/cal-core";
import type { EventDraft, WriteTarget } from "../../src/port.js";
import { bench } from "./recurrence-corpus.js";

const options = {
  call_link: [false, false, true, true],
  floating_time: [false, false, true, true],
  reminders_many: [true, false, true, true],
  guests: [true, true, true, false],
  guests_on_series: [false, false, false, false],
  cancel_message: [false, true, false, false],
  private_on_occurrence: [false, true, true, true],
};
export const matrix = (["google", "microsoft", "icloud", "caldav"] as const).flatMap((place, index) =>
  (Object.keys(options) as (keyof typeof options)[]).map((word) => ({
    place,
    word,
    offered: options[word][index]!,
    provider: place === "icloud" ? ("caldav" as const) : place,
  })),
);
export async function providerPress({ word, place, provider }: (typeof matrix)[number]) {
  const series = word === "guests_on_series" || word === "private_on_occurrence";
  const audience = word === "guests" || word === "cancel_message";
  const b = await bench(provider === "caldav" ? "caldav:local" : provider, true, {
    schedule: place !== "caldav" || word === "cancel_message",
    invitation: audience,
  });
  const { writer, c, cal } = b;
  const signal = new AbortController().signal;
  const at = (h: number) =>
    word === "floating_time"
      ? floating(wall(2026, 11, 23, h))
      : zoned(wall(2026, 11, 23, h), "Europe/Zurich");
  const guest = { email: ["guest", "example.invalid"].join("@"), name: null, optional: false };
  const event: EventDraft = {
    start: at(9),
    end: at(10),
    summary: "Practice",
    description: null,
    location: null,
    url: word === "call_link" ? "https://call.example.invalid/room" : null,
    busy: true,
    private: false,
    rule: series ? parseRRule("FREQ=WEEKLY;COUNT=10") : null,
    attendees: audience ? [guest] : [],
    organizer: audience ? ["host", "example.invalid"].join("@") : null,
    alarms: word === "reminders_many" ? [10, 30] : [],
  };
  try {
    const made = await writer.create(c, cal, { key: { hex: "a".repeat(32) }, event }, signal);
    if (!series && word !== "cancel_message") return made.ok ? "accepted" : made.reason;
    if (!made.ok) throw new Error("fixture create " + made.reason);
    const item = made.items[0];
    if (item?.kind !== "upsert") throw new Error("no saved event");
    const original = Date.UTC(2026, 11, 14, 8);
    const target: WriteTarget = {
      id: item.id,
      version: item.version,
      text: item.text,
      occurrence: word === "private_on_occurrence" ? instant(original) : null,
      ...(series && { recurringSeries: true }),
      audience: { organizer: item.event.organizer?.email ?? null, guests: audience ? [guest.email] : [] },
      writeKey: { hex: "b".repeat(32) },
    };
    b.generate?.(item.id, original, original + 3600000);
    const result =
      word === "cancel_message"
        ? await writer.remove(c, cal, { ...target, cancellationMessage: "Practice cancelled" }, signal)
        : await writer.change(
            c,
            cal,
            target,
            word === "guests_on_series" ? { attendees: [guest] } : { private: true },
            signal,
          );
    return result.ok ? "accepted" : result.reason;
  } finally {
    await b.close();
  }
}

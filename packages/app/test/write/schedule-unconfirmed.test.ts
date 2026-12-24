/** A Send Later nobody could confirm may have gone: the send line never says "not sent, try again" of it. */
import { expect, it } from "vitest";
import { sendLine } from "@ohmail/app-logic/writing/send-line";
import { phaseFor } from "@ohmail/app-logic/writing/mail-send";
import { statusWords } from "../../src/write/status/status-words.js";
import de from "../../messages/write.de.json";
import en from "../../messages/write.en.json";

const words = (catalogue: typeof en, key: string): string => {
  const t = (name: string) =>
    name.split(".").reduce<unknown>((at, part) => (at as Record<string, unknown>)[part], catalogue.write);
  return statusWords(t as Parameters<typeof statusWords>[0], key, { sendLineValues: () => ({ size: "" }) })!;
};

it("asks to look in Sent and under Scheduled, in both languages, and offers no new try", () => {
  const state = phaseFor({
    id: "a",
    key: "k",
    status: "rolled_back",
    seq: null,
    error: { message: "x", code: "schedule_unconfirmed", status: null },
  } as Parameters<typeof phaseFor>[0]);
  const line = sendLine(state, false)!;
  expect(line).toEqual({ tone: "warn", key: "statusScheduleUnconfirmed" });
  expect(words(en, line.key)).toMatch(/may have gone already.*Sent.*Scheduled/u);
  expect(words(de as typeof en, line.key)).toMatch(/Vielleicht.*Gesendet.*Geplant/u);
  for (const said of [words(en, line.key), words(de as typeof en, line.key)]) {
    expect(said).not.toMatch(/Not sent|try again|Nicht gesendet|erneut/iu);
  }
});

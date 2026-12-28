/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useStanding } from "../../src/reader/invitation-standing.js";

const world = vi.hoisted(() => ({ locale: "en", asked: [] as string[] }));

vi.mock("@ohmail/app-logic/reading", () => ({ usePresentedMirror: () => null }));
vi.mock("../../src/calendar/use-event-letters.js", () => ({ useLetterWay: () => () => undefined }));
vi.mock("../../src/calendar/EventActionQuestion.js", () => ({
  repeatLine: (_value: string, _start: string, _text: unknown, locale: string) =>
    locale === "de" ? "Jeden Tag" : "Every day",
}));
vi.mock("../../src/text/index.js", async () => {
  const en = (await import("../../messages/reader-invitation.en.json")).default.readerInvitation;
  const de = (await import("../../messages/reader-invitation.de.json")).default.readerInvitation;
  const calendar: Record<string, string> = { "actions.repeat.dates": "Just these dates" };
  return {
    useLocale: () => world.locale,
    useText: (namespace: string) => {
      const shelf: Record<string, string> =
        namespace === "readerInvitation" ? (world.locale === "de" ? de : en) : calendar;
      return (key: string, values: Record<string, string> = {}) => {
        world.asked.push(key);
        return (shelf[key] ?? "").replaceAll("{rule}", values.rule ?? "");
      };
    },
  };
});

afterEach(cleanup);

type Props = Parameters<typeof useStanding>[0];

const start = { kind: "instant", value: "20261228T090000Z" } as const;

/** A weekday series with an exception day: the rule plus extra dates and exceptions. */
const props = (listed: boolean, copyable: boolean): Props =>
  ({
    message: { id: "letter-one" },
    invitation: {
      uid: "meeting-one",
      organizer: "host@host.example",
      method: "REQUEST",
      recurrenceId: "",
      sequence: 1,
    },
    repeat: "FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR",
    listed,
    copyable,
  }) as Props;

it("warns when a repeating invitation has exceptions to its rule", () => {
  world.locale = "en";
  const english = renderHook(() => useStanding(props(true, false), undefined, start));
  expect(english.result.current.repeats).toBe("Every day · Additional dates or exceptions apply.");
  english.unmount();

  world.locale = "de";
  const german = renderHook(() => useStanding(props(true, false), undefined, start));
  expect(german.result.current.repeats).toBe("Jeden Tag · Es gibt Zusatztermine oder Ausnahmen.");
  german.unmount();
});

it("keeps an uninterrupted series to its own rule", () => {
  world.locale = "en";
  world.asked = [];
  const plain = renderHook(() => useStanding(props(false, true), undefined, start));
  expect(plain.result.current.repeats).toBe("Every day");
  expect(world.asked).not.toContain("repeatExceptions");
  plain.unmount();
});

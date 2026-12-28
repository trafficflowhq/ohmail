/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { readerZones } from "@ohmail/app-logic/calendar";
import { createTranslator } from "use-intl/core";
import en from "../../messages/calendar.en.json";
import { overlapTags, useOverlapTags } from "../../src/calendar/overlap-tags.js";
import type { CalendarEventFace } from "../../src/calendar/faces.js";
import type { Text } from "../../src/text/index.js";

const zones = readerZones();
const offsetAt = vi.spyOn(zones, "offsetAt");
const t = createTranslator({ locale: "en", namespace: "calendar", messages: en }) as Text;

function zonedFace(id: string, title: string, hour: number): CalendarEventFace {
  const wall = (at: number) => ({ year: 2026, month: 1, day: 12, hour: at, minute: 0, second: 0 });
  return {
    id,
    title,
    state: "plain",
    tone: null,
    start: { kind: "zoned", tzid: "Europe/Zurich", wall: wall(hour) },
    end: { kind: "zoned", tzid: "Europe/Zurich", wall: wall(hour + 2) },
  } as unknown as CalendarEventFace;
}

afterEach(() => {
  cleanup();
  offsetAt.mockClear();
});

it("keeps the tags for one face and asks nothing again on a rerender", () => {
  const faces = [0, 1, 2, 3, 4, 5].map((i) => zonedFace(String(i), String(i), 8 + i));
  const event = faces[0]!;
  const beside = [event, faces[1]!];
  const { result, rerender } = renderHook(() =>
    useOverlapTags(event, faces, "Europe/Zurich", zones, t, beside),
  );
  expect(result.current).toEqual([{ text: "overlaps 1", tone: null }]);
  expect(offsetAt.mock.calls.length).toBeGreaterThan(0);
  offsetAt.mockClear();
  rerender();
  expect(offsetAt.mock.calls.length).toBe(0);
  expect(result.current).toEqual([{ text: "overlaps 1", tone: null }]);
});

it("answers as the pure helper for every selection and a held meeting", () => {
  const faces = [0, 1, 2, 3, 4, 5].map((i) => zonedFace(String(i), String(i), 8 + i));
  const held: CalendarEventFace = { ...faces[0]!, busy: false };
  const drawn: [CalendarEventFace, readonly CalendarEventFace[] | undefined][] = [
    [faces[0], undefined],
    [faces[3], undefined],
    [faces[5], undefined],
    [held, undefined],
    [faces[0], [faces[0], faces[1]!]],
  ];
  const { result, rerender } = renderHook(
    (props: {
      e: CalendarEventFace;
      faces: readonly CalendarEventFace[];
      beside?: readonly CalendarEventFace[];
      t: Text;
    }) => useOverlapTags(props.e, props.faces, "Europe/Zurich", zones, props.t, props.beside),
    { initialProps: { e: drawn[0][0], faces, t, beside: drawn[0][1] } },
  );
  for (const [e, beside] of drawn) {
    rerender({ e, faces, t, beside });
    expect(result.current).toEqual(
      overlapTags(e, [...faces, ...(beside ?? [])], "Europe/Zurich", zones, t, beside),
    );
  }
  const prefixed = vi.fn((key: string, args?: { title?: string }) => `x ${t(key, args)}`) as unknown as Text;
  rerender({ e: faces[0], faces, t: prefixed, beside: [faces[0], faces[1]!] });
  expect(result.current).toEqual([{ text: "x overlaps 1", tone: null }]);
});

/**
 * WHAT THE TEST ASKS: two presses of Copy for the same meeting start one write; a settled copy frees the next press.
 */
/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { TextProvider } from "../../src/text/index.js";
import { useEventCall } from "../../src/calendar/event-call.js";
import type { CalendarEventFace } from "../../src/calendar/faces.js";
import calendarEn from "../../messages/calendar.en.json" with { type: "json" };

const report = vi.hoisted(() => vi.fn());
const host = vi.hoisted(() => {
  const settles: ((copied: boolean) => void)[] = [];
  const record = {
    id: "one",
    calendarId: "c",
    status: "confirmed",
    heldBack: false,
    callLink: "https://example.test/join",
  };
  return {
    settles,
    wires: { calendar: { events: () => [{ record }] } },
    engine: { store: { entries: () => [{ entity: { id: "c", shown: true, access: "owner" } }] } },
    features: {
      reader: {
        copy: () =>
          new Promise<boolean>((resolve) => {
            settles.push(resolve);
          }),
      },
    },
  };
});

vi.mock("../../src/frame/commands.js", () => ({ useReport: () => report, useFrame: () => ({ host }) }));

afterEach(() => {
  cleanup();
  report.mockClear();
  host.settles.length = 0;
});

function useCallProbe() {
  return useEventCall({ recordId: "one" } as CalendarEventFace);
}

function useCall() {
  return renderHook(useCallProbe, {
    wrapper: ({ children }) => (
      <TextProvider locale="en" messages={calendarEn} timeZone="UTC">
        {children}
      </TextProvider>
    ),
  });
}

it("one pending copy: the second press of the same link starts no new write", async () => {
  const { result } = useCall();
  act(() => {
    result.current?.copy?.onPress();
  });
  act(() => {
    result.current?.copy?.onPress();
  });
  expect(host.settles).toHaveLength(1);
  await act(async () => {
    host.settles.pop()?.(true);
    await Promise.resolve();
  });
  await vi.waitFor(() => expect(report).toHaveBeenCalledWith("Copied"));
  expect(report).toHaveBeenCalledTimes(1);
});

it("after the copy settles a new press writes again and a refusal is reported once", async () => {
  const { result } = useCall();
  act(() => {
    result.current?.copy?.onPress();
  });
  await act(async () => {
    host.settles.pop()?.(true);
    await Promise.resolve();
  });
  await vi.waitFor(() => expect(report).toHaveBeenCalledWith("Copied"));
  act(() => {
    result.current?.copy?.onPress();
  });
  expect(host.settles).toHaveLength(1);
  await act(async () => {
    host.settles.pop()?.(false);
    await Promise.resolve();
  });
  await vi.waitFor(() => expect(report).toHaveBeenCalledWith("Couldn’t copy the link. Try again."));
  expect(report).toHaveBeenCalledTimes(2);
});

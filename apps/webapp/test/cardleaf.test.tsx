/** @vitest-environment jsdom */
/**
 * Which appointment an Add-to-calendar button in a letter opens: every full button and the
 * compact portal's button must name their own event (summary + when) through one hidden
 * description per event, and a cancellation must still offer no Add.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as React from "react";
import { cleanup, render } from "@testing-library/react";
import { parseIcsEvent } from "@trafficflow/core/ics";
import { IcsEventCards, formatWhen } from "../app/components/IcsEventCard";
import { setActiveFormatZone } from "../app/shell/locale";

const { create } = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock("@ohmail/app/reader", () => ({
  useNewEvent: () => create,
  calendarFileSeed: () => ({}),
  calendarFileDay: () => "2027-01-04",
}));
vi.mock("@ohmail/app/text", () => ({
  useText: () => (key: string) =>
    key === "add" ? "Add to calendar" : key === "file.untitled" ? "Untitled" : key,
}));

(globalThis as unknown as { React: unknown }).React = React;
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const h = React.createElement;

const publish = (summary: string, start: string) =>
  parseIcsEvent(
    ["BEGIN:VCALENDAR", "METHOD:PUBLISH", "BEGIN:VEVENT", `SUMMARY:${summary}`, `DTSTART:${start}`,
      "END:VEVENT", "END:VCALENDAR"].join("\r\n"),
  )!;

let portalHost: HTMLElement | null = null;

const adds = () => [...document.querySelectorAll("button")].filter((b) => b.textContent === "Add to calendar");

beforeEach(() => {
  setActiveFormatZone("UTC");
  portalHost = document.createElement("div");
  document.body.append(portalHost);
});

afterEach(() => {
  cleanup();
  portalHost?.remove();
  portalHost = null;
  setActiveFormatZone(null);
  create.mockClear();
});

describe("the Add button says which appointment it opens", () => {
  it("every Add names its own event, and the portal's Add names the first one", () => {
    const clinic = publish("Clinic", "20270104T090000Z");
    const lunch = publish("Lunch", "20270105T120000Z");
    const view = render(h(IcsEventCards, {
      events: [{ partId: "1", event: clinic }, { partId: "2", event: lunch }],
      reader: { compactTarget: portalHost },
    }));
    const full = adds().filter((b) => view.container.contains(b));
    expect(full).toHaveLength(2);
    const ids: string[] = [];
    for (const [button, event] of [[full[0], clinic], [full[1], lunch]] as const) {
      const id = button.getAttribute("aria-describedby");
      expect(id, "the full button carries a description").toBeTruthy();
      expect(document.getElementById(id!)?.textContent).toBe(`${event.summary} ${formatWhen(event.start, event.end)}`);
      expect([...document.querySelectorAll("*")].filter((el) => el.id === id).length, "one node per id").toBe(1);
      ids.push(id!);
    }
    expect(ids[0], "the two events get distinct ids").not.toBe(ids[1]);
    const portalAdd = adds().find((b) => portalHost!.contains(b));
    expect(portalAdd?.getAttribute("aria-describedby")).toBe(ids[0]);
  });

  it("a cancelled invitation offers no Add", () => {
    const gone = parseIcsEvent(
      ["BEGIN:VCALENDAR", "METHOD:CANCEL", "BEGIN:VEVENT", "STATUS:CANCELLED", "SUMMARY:Gone",
        "DTSTART:20270106T100000Z", "END:VEVENT", "END:VCALENDAR"].join("\r\n"),
    )!;
    render(h(IcsEventCards, { events: [{ partId: "1", event: gone }], reader: { compactTarget: portalHost } }));
    expect(adds()).toHaveLength(0);
  });
});

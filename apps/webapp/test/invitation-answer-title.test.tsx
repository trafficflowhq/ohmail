/** @vitest-environment jsdom */
/**
 * An answer to an invitation carries no title of its own (the private reply omits SUMMARY), so
 * a known answer (accepted, declined, tentative) titles both the full and the compact card
 * "Reply" instead of the untitled file title — while the status stays. Summaries, other
 * methods and a reply without a known status keep what they show today.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as React from "react";
import { cleanup, render } from "@testing-library/react";
import { parseIcsEvent } from "@trafficflow/core/ics";
import { IcsEventCards } from "../app/components/IcsEventCard";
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

const reply = (extra: readonly string[]) =>
  parseIcsEvent(
    ["BEGIN:VCALENDAR", "METHOD:REPLY", "BEGIN:VEVENT", "UID:one@example.com",
      "ORGANIZER:mailto:organizer@example.com", ...extra, "DTSTART:20270104T090000Z",
      "END:VEVENT", "END:VCALENDAR"].join("\r\n"),
  )!;

const publish = (lines: readonly string[]) =>
  parseIcsEvent(
    ["BEGIN:VCALENDAR", "METHOD:PUBLISH", "BEGIN:VEVENT", "UID:two@example.com", ...lines,
      "DTSTART:20270105T120000Z", "END:VEVENT", "END:VCALENDAR"].join("\r\n"),
  )!;

let portalHost: HTMLElement | null = null;

const titlesIn = (host: HTMLElement) =>
  [...host.querySelectorAll(".oh-invcard-title")].map((el) => el.textContent);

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

describe("an answer to an invitation carries no title", () => {
  it("an accepted, declined or tentative answer titles both cards Reply and keeps its status", () => {
    const answers = [
      ["ACCEPTED", "Accepted"],
      ["DECLINED", "Declined"],
      ["TENTATIVE", "Tentative"],
    ] as const;
    for (const [partstat, status] of answers) {
      const view = render(h(IcsEventCards, {
        events: [{ partId: "1", event: reply([`ATTENDEE;PARTSTAT=${partstat}:mailto:me@example.com`]) }],
        reader: { compactTarget: portalHost },
      }));
      expect(titlesIn(view.container), `full card, ${status}`).toEqual(["Reply"]);
      expect(titlesIn(portalHost!), `compact card, ${status}`).toEqual(["Reply"]);
      expect(view.container.querySelector(".oh-invcard-kind")?.textContent).toBe(status);
      expect(portalHost!.querySelector('[role="group"]')?.getAttribute("aria-label")).toBe(status);
      cleanup();
    }
  });

  it("a summary stays the title, and a reply without a known status keeps its fallback", () => {
    const named = render(h(IcsEventCards, {
      events: [{ partId: "1", event: reply(["SUMMARY:Lunch", "ATTENDEE;PARTSTAT=ACCEPTED:mailto:me@example.com"]) }],
      reader: { compactTarget: portalHost },
    }));
    expect(titlesIn(named.container)).toEqual(["Lunch"]);
    expect(titlesIn(portalHost!)).toEqual(["Lunch"]);
    cleanup();

    const generic = render(h(IcsEventCards, {
      events: [{ partId: "1", event: reply(["ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:me@example.com"]) }],
      reader: { compactTarget: portalHost },
    }));
    expect(titlesIn(generic.container)).toEqual(["Untitled"]);
    expect(titlesIn(portalHost!)).toEqual(["Untitled"]);
    expect(generic.container.querySelector(".oh-invcard-kind")?.textContent).toBe("Reply");
  });

  it("an untitled published event keeps its compact title and its Add", () => {
    const view = render(h(IcsEventCards, {
      events: [{ partId: "1", event: publish([]) }],
      reader: { compactTarget: portalHost },
    }));
    expect(titlesIn(portalHost!)).toEqual(["Untitled"]);
    expect([...view.container.querySelectorAll("button")].filter((b) => b.textContent === "Add to calendar")).toHaveLength(1);
  });
});
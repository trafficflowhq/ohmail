/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { parseIcsEvent } from "@trafficflow/core/ics";
import { IcsEventCard } from "../app/components/IcsEventCard";
import { DEFAULT_LOCALE, setActiveCatalog, setActiveFormatZone } from "../app/shell/locale";

/**
 * A COUNTER the reader re-reads after the clock changed: both times — the proposal and the
 * struck-out replaced one — must render in the reader's CURRENT zone, not the zone of the first
 * render. One root, rendered twice with the very same parsed event, so anything memoized on the
 * event alone would keep the first render's zone.
 */

(globalThis as unknown as { React: unknown }).React = React;
const h = React.createElement;
const act = (React as unknown as { act: (cb: () => Promise<void> | void) => Promise<void> }).act;
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const COUNTER_ICS = [
  "BEGIN:VCALENDAR",
  "METHOD:COUNTER",
  "BEGIN:VEVENT",
  "SUMMARY:Clinic",
  "DTSTART:20260730T130000Z",
  "DTEND:20260730T133000Z",
  "X-MS-OLDSTART:20260730T080000Z",
  "X-MS-OLDEND:20260730T083000Z",
  "END:VEVENT",
  "END:VCALENDAR",
].join("\r\n");

let root: Root | null = null;
let host: HTMLDivElement | null = null;

afterEach(async () => {
  if (root) await act(async () => { root!.unmount(); });
  root = null;
  host?.remove();
  host = null;
  setActiveCatalog(DEFAULT_LOCALE, null);
  setActiveFormatZone(null);
});

describe("a mailed proposal keeps both times in the reader's current zone", () => {
  it("moves proposal and old time together when the zone changes under a rerender", async () => {
    const event = parseIcsEvent(COUNTER_ICS)!;
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);

    setActiveFormatZone("UTC");
    await act(async () => { root!.render(h(IcsEventCard, { event })); });
    expect(host.querySelector(".ics-when")!.textContent).toContain("13:00");
    expect(host.querySelector(".ics-when")!.textContent).toContain("13:30");
    const prevFirst = host.querySelector(".ics-prev s")!;
    expect(prevFirst.textContent).toContain("08:00");
    expect(prevFirst.textContent).toContain("08:30");

    setActiveFormatZone("Europe/Zurich");
    await act(async () => { root!.render(h(IcsEventCard, { event })); });
    expect(host.querySelector(".ics-when")!.textContent).toContain("15:00");
    expect(host.querySelector(".ics-when")!.textContent).toContain("15:30");
    const prevSecond = host.querySelector(".ics-prev s")!;
    expect(prevSecond.textContent).toContain("10:00"); // 08:00Z is 10:00 in Zurich
    expect(prevSecond.textContent).toContain("10:30");
  });
});
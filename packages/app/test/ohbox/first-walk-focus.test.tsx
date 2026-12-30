/** @vitest-environment jsdom */
/**
 * THE FIRST KEYBOARD STEP INTO THE OHBOX'S LIST. A first `j` or `k` enters the list from no cursor: it hands the
 * keyboard to the list, so the row the cursor landed on holds it and Tab walks the row's own controls — never the
 * page. Any other focus (a field) and any other move (a passive selection, an empty list) is left alone.
 */
import type { EngineMessage } from "@ohmail/wire";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setFormatWords } from "@ohmail/app-logic/text";
import { Frame } from "../../src/frame/Frame.js";
import { NONE } from "../../src/host/index.js";
import { MailGround, mailPlaces, mailReader } from "../../src/mail/index.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import searchEn from "../../messages/search.en.json" with { type: "json" };
import frameEn from "../../messages/frame.en.json" with { type: "json" };
import tagsEn from "../../messages/tags.en.json" with { type: "json" };
import { bodyDouble, fakeMail, letter, WORDS } from "../reader/support/mail.js";
import { fakeHost } from "../support/fake-host.js";
import { fakeAddress, fakeWindow } from "../support/fake-window.js";

/** The letters' sender, admitted by a rule: the partition presents a decided sender's mail in the Ohbox. */
const SENDER = { name: "Cedar studio", address: "cedar@kiln.example" };
const ADMITTED = {
  "rule:r1": {
    id: "r1",
    kind: "sender",
    match: "cedar@kiln.example",
    destination: "INBOX",
    priority: 0,
    provenance: "manual",
    enabled: true,
    stats: { hits: 0, lastHitAt: null, demotions: 0 },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
};
/** The host's reader over the ground, made once as a host makes it: its doors are the ground's. */
const READER = mailReader({ body: bodyDouble().body, look: NONE });
const MESSAGES = { ...WORDS.en, ...tagsEn, cursor: frameEn.cursor } as Messages;
/** A letter's day in November 2026, at nine in the morning by the world's clock. */
const at = (day: number, over: Partial<EngineMessage> = {}): Partial<EngineMessage> => {
  const instant = new Date(Date.UTC(2026, 10, day, 9)).toISOString();
  return { date: instant, arrivedAt: instant, from: SENDER, ...over };
};
/** Two letters of one admitted sender, in no thread, newest first as the list draws them. */
const TWO = [
  letter("older", at(10, { subject: "Glaze order" })),
  letter("newer", at(12, { subject: "Studio keys" })),
];

function seat(o: { letters?: readonly EngineMessage[]; first?: string } = {}) {
  const mail = fakeMail(o.letters ?? TWO, [], {}, ADMITTED);
  const address = fakeAddress(o.first ?? "#/ohbox");
  const { host } = fakeHost({
    engine: mail.engine,
    service: "self",
    scope: "acct-1",
    places: mailPlaces(),
    above: MailGround,
    reader: READER,
    window: fakeWindow("desktop"),
    address,
  });
  render(
    <TextProvider locale="en" messages={MESSAGES} timeZone="Europe/Zurich">
      <Frame host={host} />
    </TextProvider>,
  );
  return { mail, address };
}

const opens = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>(".oh-row-open")];
const press = (key: string): void => {
  fireEvent.keyDown(document.activeElement ?? document.body, { key });
};
/** Where a Tab from the focused control would land: the next focusable element in document order. */
const nextStop = (from: HTMLElement): HTMLElement | null => {
  const stops = [...document.querySelectorAll<HTMLElement>("button, input, [tabindex]")].filter(
    (el) => el.tabIndex >= 0 && !el.hasAttribute("disabled"),
  );
  return stops[stops.indexOf(from) + 1] ?? null;
};

beforeEach(() => {
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
  Element.prototype.scrollIntoView ??= () => undefined;
});
afterEach(() => {
  setFormatWords(null);
  cleanup();
  vi.useRealTimers();
});

describe("the first walk step into the list from the page", () => {
  it("the first j puts the keyboard on the first row, and a Tab from there reaches that row's selection control", async () => {
    seat();
    await act(async () => undefined);
    expect(document.querySelectorAll(".oh-row[data-id]").length).toBe(2);
    expect(document.activeElement).toBe(document.body);
    press("j");
    await vi.waitFor(() => {
      expect(opens()[0]).toBe(document.activeElement);
    });
    const next = nextStop(document.activeElement as HTMLElement);
    expect(next).not.toBeNull();
    expect(next!.matches(".oh-selection-circle")).toBe(true);
    expect(next!.closest(".oh-row-slot")?.contains(opens()[0]!)).toBe(true);
  });

  it("on a fresh mount the first k puts the keyboard on the last row", async () => {
    seat();
    await act(async () => undefined);
    expect(document.activeElement).toBe(document.body);
    press("k");
    await vi.waitFor(() => {
      expect(opens()[opens().length - 1]).toBe(document.activeElement);
    });
  });

  it("a selection that came without a key press leaves the focus where it stands", async () => {
    seat({ first: "#/ohbox/t/newer" });
    await act(async () => undefined);
    await vi.waitFor(() => {
      expect(document.querySelector(".oh-row[data-open]")).not.toBeNull();
    });
    expect(document.activeElement).toBe(document.body);
  });

  it("a step key typed in a field keeps the keyboard in the field", async () => {
    seat();
    await act(async () => undefined);
    const field = document.createElement("input");
    document.body.append(field);
    field.focus();
    expect(document.activeElement).toBe(field);
    press("j");
    await act(async () => undefined);
    expect(document.activeElement).toBe(field);
    field.remove();
  });

  it("an empty list takes no focus from the page", async () => {
    seat({ letters: [] });
    await act(async () => undefined);
    expect(document.activeElement).toBe(document.body);
    press("j");
    await act(async () => undefined);
    expect(document.activeElement).toBe(document.body);
  });
});

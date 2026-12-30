/** @vitest-environment jsdom */
/**
 * THE RAIL'S NUMBERS IN THE PERSON'S LANGUAGE. A place gives its count as a NUMBER; the frame alone writes it the
 * way the folder rail writes it, in the side bar's badge, in the name said to a screen reader, and on the phone's
 * dock. Below a thousand the text stays as it is, and a place with no count holds no badge.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Frame } from "../../src/frame/Frame.js";
import type { PaneProps, PlaceEntry } from "../../src/frame/contract.js";
import { TextProvider } from "../../src/text/index.js";
import { fakeHost, NO_ENGINE } from "../support/fake-host.js";
import { fakeAddress, fakeWindow } from "../support/fake-window.js";
import { FRAME_WORDS } from "../support/frame-words.js";

function List(_: PaneProps) {
  return <p>the list</p>;
}

/** A place of the frame with its count as a number, the way every place gives it; null holds no count at all. */
function countingPlace(id: PlaceEntry["id"], count: number | null): PlaceEntry {
  const useCount = () => (count === null ? null : { count, hot: false });
  return {
    id,
    body: "counted",
    rail: { group: "main", icon: "ohbox", label: "title", useCount },
    panes: { kind: "columns", List, Reading: "reader" },
  };
}

function frameOf(
  locale: "en" | "de",
  device: "desktop" | "phone",
  screener: number | null,
  ohbox: number | null,
) {
  const made = fakeHost({
    engine: NO_ENGINE,
    service: "self",
    scope: "acct-1",
    window: fakeWindow(device),
    address: fakeAddress("#/ohbox"),
    places: { screener: countingPlace("screener", screener), ohbox: countingPlace("ohbox", ohbox) },
  });
  return (
    <TextProvider locale={locale} messages={FRAME_WORDS[locale]} timeZone="Europe/Zurich">
      <Frame host={made.host} />
    </TextProvider>
  );
}

beforeEach(() => {
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
});
afterEach(cleanup);

describe("the rail's numbers in the person's language", () => {
  it("writes a Screener's four-figure wait in German, in the badge and in the name said", () => {
    render(frameOf("de", "desktop", 1234, null));
    expect(screen.getByText("1.234")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Screener 1.234" })).toBeTruthy();
  });

  it("writes it in English with its own sign", () => {
    render(frameOf("en", "desktop", 1234, null));
    expect(screen.getByText("1,234")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Screener 1,234" })).toBeTruthy();
  });

  it("writes the Ohbox entry the same way", () => {
    render(frameOf("de", "desktop", null, 1234));
    expect(screen.getByText("1.234")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Ohbox 1.234" })).toBeTruthy();
  });

  it("leaves three figures alone and holds a count of nothing away", () => {
    render(frameOf("en", "desktop", 999, null));
    expect(screen.getByText("999")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Ohbox" })).toBeTruthy();
    expect(document.querySelectorAll(".oh-railentry-count").length).toBe(1);
  });

  it("writes the same text on the phone's dock", () => {
    render(frameOf("de", "phone", 1234, null));
    expect(screen.getByText("1.234")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Screener, 1.234" })).toBeTruthy();
  });
});

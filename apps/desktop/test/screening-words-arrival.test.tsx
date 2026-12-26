/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "use-intl";

import { en } from "../../../test/support/web-catalogues.js";
import type { ScreeningPreference } from "../src/local-screening.js";
import { DesktopScreeningWords } from "../src/DesktopScreeningWords.js";

/**
 * A parent refresh can hand the pane words while the pane's own opening read is still out. That
 * late read must not undo words already on screen — neither a refusal arriving after the refresh
 * nor a success arriving after it.
 */

const mock = vi.hoisted(() => {
  const queue: {
    resolve: (value: { state: "ready"; pref: ScreeningPreference }) => void;
    reject: (reason: Error) => void;
  }[] = [];
  const readScreening = vi.fn(() =>
    new Promise<{ state: "ready"; pref: ScreeningPreference }>((resolve, reject) => {
      queue.push({ resolve, reject });
    }),
  );
  const saveOhboxBar = vi.fn();
  return { queue, readScreening, saveOhboxBar };
});

vi.mock("../src/local-screening.js", async () => ({
  ...(await vi.importActual<typeof import("../src/local-screening.js")>("../src/local-screening.js")),
  readScreening: mock.readScreening,
  saveOhboxBar: mock.saveOhboxBar,
}));

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const act = (React as unknown as { act: (cb: () => Promise<void> | void) => Promise<void> }).act;
const h = React.createElement;

const FRESH: ScreeningPreference = { ohboxPolicy: null, ohboxBar: "Fresh words", defaultBar: "Default words" };
const OLD: ScreeningPreference = { ohboxPolicy: null, ohboxBar: "Old words", defaultBar: "Default words" };

let hostEl: HTMLDivElement;
let root: Root;

function draw(latest: ScreeningPreference | null): void {
  root.render(h(
    IntlProvider,
    { locale: "en", messages: en, timeZone: "UTC" },
    h(DesktopScreeningWords, { door: "cloud" as const, latest }),
  ));
}

async function mount(latest: ScreeningPreference | null): Promise<void> {
  hostEl = document.createElement("div");
  document.body.append(hostEl);
  root = createRoot(hostEl);
  await act(async () => { draw(latest); });
}

const textareas = (): HTMLTextAreaElement[] => [...hostEl.querySelectorAll("textarea")];

beforeEach(() => {
  mock.queue.length = 0;
  mock.readScreening.mockClear();
  mock.saveOhboxBar.mockClear();
});

afterEach(async () => {
  await act(() => root.unmount());
  hostEl.remove();
  expect(mock.saveOhboxBar).not.toHaveBeenCalled();
});

describe("words that arrive while the opening read is still out", () => {
  it("keeps the words a parent refreshed in when the opening read later refuses", async () => {
    await mount(null);
    await act(async () => { draw(FRESH); });
    expect(textareas()[0]!.value).toBe("Fresh words");

    await act(async () => { mock.queue[0]!.reject(new Error("late refusal")); });
    expect(textareas()).toHaveLength(1);
    expect(textareas()[0]!.value).toBe("Fresh words");

    await act(() => root.unmount());
    await mount(FRESH);
    await act(async () => { mock.queue[1]!.resolve({ state: "ready", pref: OLD }); });
    expect(textareas()[0]!.value).toBe("Fresh words");
  });

  it("shows the opening read itself when no parent preference has arrived", async () => {
    await mount(null);
    await act(async () => { mock.queue[0]!.resolve({ state: "ready", pref: OLD }); });
    expect(textareas()).toHaveLength(1);
    expect(textareas()[0]!.value).toBe("Old words");
  });
});
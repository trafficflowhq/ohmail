/** @vitest-environment jsdom */
/** Coming back to the window must re-render the pane's "last checked" age — no check, no shell read. */
import { afterEach, describe, expect, it, vi } from "vitest";
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { ThemeProvider } from "@ohmail/ui";
import { DesktopUpdate } from "../src/DesktopUpdate.js";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = React.createElement;
const act = (React as unknown as { act: (cb: () => Promise<void> | void) => Promise<void> }).act;

(window as unknown as { matchMedia: (q: string) => MediaQueryList }).matchMedia ??= ((query: string) =>
  ({
    matches: false, media: query, onchange: null,
    addListener() {}, removeListener() {},
    addEventListener() {}, removeEventListener() {},
    dispatchEvent() { return false; },
  })) as never;

/** The shell's up-to-date answer, plus how many times the pane pulled it. */
const shellState = vi.hoisted(() => ({
  count: 0,
  wire: {
    version: "0.13.4",
    state: "idle",
    offered: null,
    canCheck: true,
    canInstall: false,
    lastCheckedAt: Date.UTC(2026, 8, 2),
    lastResult: "upToDate",
  },
}));

/* The sentence is its key and its values: the age is one of them, worked out by the pane's own formatter. */
vi.mock("next-intl", async () => ({
  ...(await vi.importActual<object>("next-intl")),
  useLocale: () => "en",
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    [key, ...Object.values(values ?? {})].join(" "),
}));

vi.mock("../src/update.js", async () => {
  const actual = await vi.importActual<typeof import("../src/update.js")>("../src/update.js");
  return {
    ...actual,
    onUpdateState: () => Promise.resolve(() => {}),
    updateState: () => {
      shellState.count += 1;
      return Promise.resolve(actual.reportOfPayload(shellState.wire));
    },
  };
});

let hostEl: HTMLDivElement;
let root: Root;

afterEach(async () => {
  if (root) await act(async () => root.unmount());
  hostEl?.remove();
  shellState.count = 0;
  vi.useRealTimers();
});

async function mount(): Promise<void> {
  hostEl = document.createElement("div");
  document.body.append(hostEl);
  root = createRoot(hostEl);
  await act(async () => {
    root.render(
      h(ThemeProvider, null, h(DesktopUpdate)),
    );
  });
  await act(async () => {
    for (let i = 0; i < 8; i += 1) await Promise.resolve();
  });
}

describe("the update pane's age follows the window back", () => {
  it("focus ten minutes later says ten minutes ago, not just now", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(shellState.wire.lastCheckedAt);
    await mount();
    expect(hostEl.textContent).toContain("just now");

    vi.setSystemTime(shellState.wire.lastCheckedAt + 10 * 60_000);
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(hostEl.textContent).toContain("10 minutes ago");
  });

  it("the return pulls from the shell never, and the version stays", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(shellState.wire.lastCheckedAt);
    await mount();
    expect(shellState.count).toBe(1);

    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(shellState.count).toBe(1);
    expect(hostEl.textContent).toContain("0.13.4");
  });
});

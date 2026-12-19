/** @vitest-environment jsdom */
import { expect, it, vi } from "vitest";
import { fakeHost, NO_ENGINE } from "../../../packages/app/test/support/fake-host.js";

// Observe the actual constructors independently of the warm-up registry.
// Refuse every import after idle, even one that the test runner could serve
// from its own module cache.
const network = vi.hoisted(() => ({
  connected: true,
}));

vi.mock("../../../packages/app/src/frame/lazy-view.js", async (original) => {
  const frame = await original<typeof import("../../../packages/app/src/frame/lazy-view.js")>();
  return {
    ...frame,
    lazyView(load: Parameters<typeof frame.lazyView>[0], options: Parameters<typeof frame.lazyView>[1]) {
      const view = frame.lazyView(
        () => (network.connected ? load() : Promise.reject(Error("offline"))),
        options,
      );
      return view;
    },
  };
});

it("prepares only offered paired settings and opens them with the network refused", async () => {
  vi.resetModules();
  network.connected = true;
  const { prepareWriting } = await import("@ohmail/app/mail");
  const { ReplySent } = await import("../../../packages/app/src/write/reply-views.js");
  const { mailPanes, mailSettings } = await import("@ohmail/app/mail");
  const { PAIRED_PANE_PARTS } = await import("../src/HostGate.js");
  const { SettingsList, SettingsReading } = await import("../../../packages/app/src/settings/lazy-place.js");
  const { BrowserGeneralSettings, BrowserFoldersPane } = await import("@ohmail/app/settings/browser");
  const { warmViews } = await import("../../../packages/app/src/mail/ground/warm-views.js");
  const settings = mailSettings(PAIRED_PANE_PARTS);
  const panes = mailPanes(PAIRED_PANE_PARTS);
  const { host } = fakeHost({
    engine: NO_ENGINE,
    service: "ownComputer",
    scope: "paired",
    places: { settings },
  });
  Object.assign(host.device.build, { surface: "pairedPage" });
  Object.assign(host.features, { account: {} });
  Object.assign(host.capabilities, { account: "signOutOnly" });
  Object.assign(host.wires, { consent: {} });
  const idle: (() => Promise<void>)[] = [];
  vi.useFakeTimers();
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  vi.stubGlobal("requestIdleCallback", (task: () => Promise<void>) => idle.push(task));
  const stop = warmViews(window, host);
  try {
    await vi.advanceTimersByTimeAsync(2000);
    await idle.shift()?.();
    await vi.advanceTimersByTimeAsync(28000);
    for (let turn = 0; turn < 100 && idle.length; turn++) await idle.shift()!();
    network.connected = false;
    await expect(prepareWriting()).resolves.toBeUndefined();
    for (const view of [SettingsList, SettingsReading, BrowserGeneralSettings, ReplySent])
      await expect(view.preload()).resolves.toBeUndefined();
    for (const id of ["rules", "tags", "signatures", "notifications", "account"] as const) {
      const pane = panes[id];
      if (pane === "none" || !pane.preload) throw Error(id);
      await expect(pane.preload()).resolves.toBeUndefined();
    }
    await expect(BrowserFoldersPane.preload()).rejects.toThrow("offline");
  } finally {
    stop();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
}, 60000);

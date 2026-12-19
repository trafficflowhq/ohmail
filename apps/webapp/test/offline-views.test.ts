/** @vitest-environment jsdom */
import { expect, it, vi } from "vitest";
import { fakeHost, NO_ENGINE } from "../../../packages/app/test/support/fake-host.js";

// Observe the actual constructors independently of the warm-up registry.
// Refuse every import after idle, even one that the test runner could serve
// from its own module cache.
const network = vi.hoisted(() => ({
  connected: true,
  doors: [] as { preload: () => Promise<void> }[],
}));

vi.mock("../../../packages/app/src/frame/lazy-view.js", async (original) => {
  const frame = await original<typeof import("../../../packages/app/src/frame/lazy-view.js")>();
  return {
    ...frame,
    lazyView(load: Parameters<typeof frame.lazyView>[0], options: Parameters<typeof frame.lazyView>[1]) {
      const view = frame.lazyView(() => network.connected ? load() : Promise.reject(Error("offline")), options);
      network.doors.push(view);
      return view;
    },
  };
});

it.each(["visible", "hidden"] as const)("can open every web mail view with imports refused after both idle passes starting %s", async (visibility) => {
  vi.resetModules();
  network.doors.length = 0;
  network.connected = true;
  vi.spyOn(document, "visibilityState", "get").mockReturnValue(visibility);
  await import("../app/(product)/mailbox/pane-parts.js");
  await import("../../../packages/app/src/calendar/mail.js");
  const { mailStages, NO_STAGE_PARTS } = await import("@ohmail/app/mail");
  mailStages(NO_STAGE_PARTS);
  const { warmViews } = await import("../../../packages/app/src/mail/ground/warm-views.js");
  const {host} = fakeHost({engine: NO_ENGINE, service:"self", scope:"acct-1"});
  const idle: (() => Promise<void>)[] = [];
  vi.useFakeTimers();
  vi.stubGlobal("requestIdleCallback", (task: () => Promise<void>) => idle.push(task));
  const stop = warmViews(window, host);
  try {
    await vi.advanceTimersByTimeAsync(2000);
    await idle.shift()!();
    await vi.advanceTimersByTimeAsync(28000);
    for(let turn=0; turn<100 && idle.length; turn++) await idle.shift()!();
    expect(network.doors.length).toBeGreaterThan(30);
    network.connected = false;
    for(const view of network.doors) await expect(view.preload()).resolves.toBeUndefined();
  } finally {
    stop();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
}, 60000);

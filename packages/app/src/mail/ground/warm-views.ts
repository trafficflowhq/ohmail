import { nextView } from "../../frame/lazy-view.js";
import { NONE, type HostContract } from "../../host/contract.js";
import { SettingsList, SettingsReading } from "../../settings/lazy-place.js";
import { ReplySent } from "../../write/reply-views.js";
import { preloadSection, sectionPreloads } from "../../settings/menu.js";
import { prepareWriting } from "../../write/rich-entry.js";

// A remount can replace the host record. Keep the original deadlines and any
// in-flight import with the mailbox, without retaining a closed session.
type Progress = { start: number; quietAt: number; prepared: boolean; running?: Promise<void> };
const progress = new WeakMap<HostContract["engine"], Progress>();

async function firstPass(host: HostContract, served: boolean) {
  // Reading and answering first: a line that drops soon after the start must leave these two.
  try {
    await prepareWriting();
  } finally {
    if (served) {
      const { calendar, places } = host.features;
      if (calendar !== NONE) calendar.preload?.();
      if (places.settings !== NONE) places.settings.rail?.preload?.();
      preloadSection(host, "ai");
    }
  }
}

/** Background tabs can outlive a release too. Let the browser throttle
 * timers, and give input in this frame priority over every later import. */
export function warmViews(win: Window, host: HostContract, frame: EventTarget = win) {
  const surface = host.device.build.surface;
  const served = surface === "web" || surface === "pairedPage";
  const state: Progress = progress.get(host.engine) ?? { start: Date.now(), quietAt: 0, prepared: false };
  progress.set(host.engine, state);
  let stopped = false;
  let timer: number | undefined;
  let idle: number | undefined;
  let retry = false;
  let away = false;
  let backoff = 1000;

  let offered: Set<() => Promise<void>> | undefined;
  const activity = () => {
    state.quietAt = Date.now() + 2000;
  };
  const events = ["keydown", "scroll", "pointerdown"];

  function schedule() {
    if (stopped || idle !== undefined || timer !== undefined || state.running) return;
    if (state.prepared && !served) return;
    const due = state.prepared ? Math.max(state.start + 30000, state.quietAt) : state.start + 2000;
    const delay = due - Date.now();
    if (delay > 0 || retry || away) {
      timer = win.setTimeout(
        () => {
          timer = undefined;
          retry = away = false;
          schedule();
        },
        Math.max(delay, away ? 60000 : retry ? backoff : 0),
      );
    } else {
      if (typeof win.requestIdleCallback === "function")
        idle = win.requestIdleCallback(prepare, { timeout: 1500 });
      else if (state.prepared) timer = win.setTimeout(prepare, 250);
      else void prepare();
    }
  }

  async function prepare() {
    timer = idle = undefined;
    if (stopped || state.running) return;
    // A press may have arrived after we reserved this idle callback.
    if (state.prepared && Date.now() < state.quietAt) return schedule();
    // Nothing served can arrive now. The connection's return starts this again, and a page the
    // browser had put aside is not told of it: look once a minute too.
    if (served && win.navigator.onLine === false) {
      away = true;
      return schedule();
    }
    if (state.prepared && surface === "pairedPage")
      offered ??= new Set([
        SettingsList.preload,
        SettingsReading.preload,
        ReplySent.preload,
        ...sectionPreloads(host),
      ]);
    const load = state.prepared ? nextView(offered) : () => firstPass(host, served);
    if (!load) return;
    state.running = load();
    try {
      await state.running;
      state.prepared = true;
      backoff = 1000;
    } catch {
      retry = true;
      backoff = Math.min(60000, backoff * 2);
    } finally {
      state.running = undefined;
    }
    schedule();
  }

  function online() {
    if (!retry && !away) return;
    win.clearTimeout(timer);
    timer = undefined;
    retry = away = false;
    schedule();
  }
  win.addEventListener("online", online);
  if (served) for (const name of events) frame.addEventListener(name, activity, true);
  if (state.running) void state.running.then(schedule, schedule);
  else schedule();
  return () => {
    stopped = true;
    win.clearTimeout(timer);
    if (idle !== undefined) win.cancelIdleCallback?.(idle);
    win.removeEventListener("online", online);
    if (served) for (const name of events) frame.removeEventListener(name, activity, true);
  };
}

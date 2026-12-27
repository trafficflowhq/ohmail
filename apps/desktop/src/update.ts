/**
 * THE APP'S OWN UPDATE, from the window's side. The updater is Rust
 * (`src-tauri/src/updater.rs`) and stays there: one pinned HTTPS request, minisign
 * verification against the compiled-in key, strictly-newer guard, install only on a press.
 * What moves here is the AFFORDANCE: on a tiling Wayland compositor the app draws no menu bar
 * (`src-tauri/src/frame.rs`), so "Check for Updates…" there is unreachable, and Settings is
 * where the app's own facts belong. Three argument-less commands cross: `updateState` reads
 * the flow's value, `updatePress` requests a check or a restart, `updatePoll` starts the launch
 * check's request without a press's dialogs; and two take one bool, `updateSetAuto` (Settings'
 * install switch) and `updateHold` (a send waits, or a draft holds files), each able to delay an
 * install, never to cause one. No "install" verb; no feed, version or file names. The one press the
 * window hands the update line, for a server that says this app is too old for it
 * (`DesktopGate.tsx`), asks the shell to check and download.
 */

/*
 * The push half is the `updater://state` event over the one receive-only
 * `core:event:allow-listen` grant — the shell can make this window hear things, never the
 * reverse. Both halves exist for `mailto_claim`'s cold-start reason: the launch check runs
 * before this bundle's scripts do, so a pane that only listened would open blank. It ASKS at
 * mount and listens afterwards. Every parse is HERE, not at the call site: the shell may be a
 * version ahead, and a state name this file does not know degrades to "unknown" — the pane
 * renders the running version and a working button, never a thrown render.
 */

import { windowEventTarget } from "./native.js";

/** The event the shell emits whenever the update flow moves. Spelled again in `updater.rs`. */
export const UPDATE_STATE_EVENT = "updater://state";

/** The menu's Restart, asking this window to save an open draft and press. Spelled again in `updater.rs`. */
export const UPDATE_RESTART_ASKED_EVENT = "updater://restart-asked";

/** A quit or a close, asking this window to write its open editors first. Spelled again in `updater.rs`. */
export const LEAVE_ASKED_EVENT = "shell://leave-asked";

/** The commands the shell registers for this file. */
const STATE_COMMAND = "update_state";
const PRESS_COMMAND = "update_press";
const POLL_COMMAND = "update_poll";
const SET_AUTO_COMMAND = "update_set_auto";
const HOLD_COMMAND = "update_hold";
const LEAVE_SAVED_COMMAND = "leave_saved";

/**
 * The native updater's stages. A stage from a newer shell becomes unknown.
 */
export const UPDATE_STATES = [
  "idle",
  "checking",
  "available",
  "downloading",
  "ready",
  "failed",
  "unknown",
] as const;

export type UpdateState = (typeof UPDATE_STATES)[number];

/**
 * What the LAST COMPLETED CHECK found — a different question from the state, and the reason it is
 * asked separately is that two of its answers share one state. A client that is up to date and a
 * client that REFUSED an update it could not identify are both `idle`, and telling somebody they
 * are up to date in the second case is untrue: an update exists and this app will not install it.
 * `never` is a window that has not seen a check finish yet, which is not the same as "up to date"
 * either.
 */
export const UPDATE_RESULTS = ["never", "upToDate", "refused", "failed", "offered"] as const;

export type UpdateResult = (typeof UPDATE_RESULTS)[number];

/**
 * HOW THIS COPY WAS INSTALLED — the shell's `InstallKind`, the reason this pane can say
 * something true on a copy that will never be offered an update. Only three kinds replace
 * their own files: the AppImage, the Windows setup and the macOS bundle. A `.deb`, an `.rpm`
 * and a Flatpak cannot, so the shell does not ask the feed on them at all — `idle` + `never`
 * is the permanent state there, and the sentence has to come from the kind rather than the
 * flow. `unknown` is a shell that did not name one (older, or a version ahead) and reads as
 * "nothing special", keeping this bundle's behaviour on such a shell what it was.
 */
export const INSTALL_KINDS = [
  "appimage",
  "deb",
  "rpm",
  "linuxPackage",
  "flatpak",
  "windowsSetup",
  "macBundle",
  "macAppStore",
  "preview",
  "unpackaged",
  "unknown",
] as const;

export type InstallKind = (typeof INSTALL_KINDS)[number];

/**
 * The sentence each install that cannot update itself leads with, by message key.
 *
 * A table rather than a boolean, because the three doors are different places: a package manager,
 * a software centre, and — for a build from source or an unpacked AppImage — nowhere but a fresh
 * download. A copy told to look in the wrong one has been sent somewhere the release is not.
 */
export const MANAGED_SENTENCE_KEYS: Partial<Record<InstallKind, string>> = {
  deb: "managedPackage",
  rpm: "managedPackage",
  linuxPackage: "managedPackage",
  flatpak: "managedFlatpak",
  macAppStore: "managedAppStore",
  preview: "managedPreview",
  unpackaged: "managedUnpackaged",
};

/** Is this install updated by something other than ohmail? */
export function updateManagedElsewhere(report: UpdateReport): boolean {
  return MANAGED_SENTENCE_KEYS[report.installKind] !== undefined;
}

/** The three kinds that replace their own files: the only ones the install switch means anything on. */
export const SELF_INSTALLING_KINDS: readonly InstallKind[] = ["appimage", "windowsSetup", "macBundle"];

/**
 * When the switch, on, installs a ready release on this copy, as the shell decides it: at quit or
 * the next start (an AppImage that stages beside itself), at quit (the Windows setup and the macOS
 * app), or only on Restart (where replacing the app needs a password).
 */
export const AUTO_INSTALLS_AT = ["quitOrLaunch", "quit", "restart"] as const;

export type AutoInstallsAt = (typeof AUTO_INSTALLS_AT)[number];

/**
 * Installs that cannot register a login item, and the sentence each shows instead of the switch.
 *
 * A sandboxed build writes `~/.config/autostart` inside its OWN data directory, which the desktop
 * session never reads: the toggle would take a press, report success and do nothing. The honest
 * mechanism is the Background portal, and until it is wired the row is replaced by a sentence
 * that says where the setting actually lives. Keyed on the install KIND rather than on a path,
 * so a build that gains the portal drops out of this table and the row returns by itself.
 */
export const AUTOSTART_UNAVAILABLE_KEYS: Partial<Record<InstallKind, string>> = {
  flatpak: "autostartSandboxed",
};

/** The sentence replacing the start-at-login row here, or null when the switch is real. */
export function autostartSentenceKey(kind: InstallKind): string | null {
  return AUTOSTART_UNAVAILABLE_KEYS[kind] ?? null;
}

export interface UpdateReport {
  /** The build running in this window. */
  version: string;
  state: UpdateState;
  /** How this copy was installed, and so whether an update could ever be installed from here. */
  installKind: InstallKind;
  /** The release available, downloading, or waiting to install. */
  offered: string | null;
  /** Download progress reported in bytes, converted to a whole percentage. */
  progressPercent?: number | null;
  /** A payload download failed after the feed check succeeded. */
  downloadFailed?: boolean;
  /** Whether a press would start a check. False while one is running and while a payload waits. */
  canCheck: boolean;
  /** Whether a press would restart into a verified payload. */
  canInstall: boolean;
  /**
   * Unix milliseconds of an installer that did not start, while its release is still on offer:
   * the next press fetches it again and retries. Null otherwise, and from a shell that does not say.
   */
  notStartedAt: number | null;
  /** Unix milliseconds of the press that started this cycle; null for a scheduled one. */
  pressedAt: number | null;
  /** Unix milliseconds, or null when no check has finished in this run. */
  lastCheckedAt: number | null;
  lastResult: UpdateResult;
  /**
   * A quit is waiting for the update's install to finish writing the app, and the window says so
   * until it closes (`update-closing.ts`). False from a shell that does not say.
   */
  closing: boolean;
  /**
   * Settings' "Install updates automatically": a ready release goes in at the next quit or launch.
   * Null from a shell that does not say: the switch is not drawn and nothing claims an install.
   */
  autoInstall: boolean | null;
  /** A send waits or a draft holds files, so no install starts. False from a shell that does not say. */
  held: boolean;
  /** A ready release goes in when ohmail quits, with no prompt. False from a shell that does not say. */
  installsOnQuit: boolean;
  /**
   * Unix milliseconds of an automatic install (at quit or at launch) that failed, while its release
   * is still the one on offer: no quit tries it again, and the line says so with Retry.
   */
  installFailedAt: number | null;
  /** When the switch, on, installs here; null from a shell that does not say, and then no switch is drawn. */
  autoInstallsAt: AutoInstallsAt | null;
}

interface TauriInternals {
  invoke(command: string, payload?: Record<string, unknown>, options?: unknown): Promise<unknown>;
  transformCallback(callback: (payload: unknown) => void, once?: boolean): number;
}

function internals(): TauriInternals | null {
  const host = globalThis as { __TAURI_INTERNALS__?: Partial<TauriInternals> };
  const found = host.__TAURI_INTERNALS__;
  if (typeof found?.invoke !== "function" || typeof found?.transformCallback !== "function") {
    return null;
  }
  return found as TauriInternals;
}

/** One member of `allowed`, or null. The closed-union rule `native.ts` states. */
function oneOf<T extends string>(value: unknown, allowed: readonly T[]): T | null {
  return typeof value === "string" && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : null;
}

/**
 * The report a payload carried, or null when it carried nothing usable. Accepts the value
 * itself or the event envelope (`{ payload }`), `native.ts`'s rule — the pull answers one
 * shape and the push the other, and one parser owns both so they cannot drift. A MISSING
 * VERSION IS THE ONE FATAL FIELD, deliberately: every other slot has an honest fallback
 * ("unknown", null, "never", a disabled button), but a pane that cannot name the build it
 * runs in has nothing true left to say, and a blank version reads as a bug in the app.
 */
export function reportOfPayload(payload: unknown): UpdateReport | null {
  let raw = payload as Record<string, unknown> | null;
  if (raw !== null && typeof raw === "object" && typeof raw.version !== "string") {
    raw = (raw as { payload?: unknown }).payload as Record<string, unknown> | null;
  }
  if (raw === null || typeof raw !== "object") return null;
  const version = typeof raw.version === "string" ? raw.version.trim() : "";
  if (version === "") return null;
  return {
    version,
    state: oneOf(raw.state, UPDATE_STATES) ?? "unknown",
    /* A kind this bundle does not know degrades to "unknown", which is the SAFE side: it drops
       this window back to the sentences the flow alone decides, rather than claiming a door
       nobody named. */
    installKind: oneOf(raw.installKind, INSTALL_KINDS) ?? "unknown",
    offered: typeof raw.offered === "string" && raw.offered !== "" ? raw.offered : null,
    ...(raw.state === "downloading" && ("downloaded" in raw || "total" in raw)
      ? { progressPercent: progressPercent(raw.downloaded, raw.total) }
      : {}),
    ...(raw.downloadFailed === true ? { downloadFailed: true } : {}),
    canCheck: raw.canCheck === true,
    canInstall: raw.canInstall === true,
    notStartedAt:
      typeof raw.notStartedAt === "number" && Number.isFinite(raw.notStartedAt)
        ? raw.notStartedAt
        : null,
    pressedAt:
      typeof raw.pressedAt === "number" && Number.isFinite(raw.pressedAt) ? raw.pressedAt : null,
    lastCheckedAt:
      typeof raw.lastCheckedAt === "number" && Number.isFinite(raw.lastCheckedAt)
        ? raw.lastCheckedAt
        : null,
    lastResult: oneOf(raw.lastResult, UPDATE_RESULTS) ?? "never",
    closing: raw.closing === true,
    autoInstall: typeof raw.autoInstall === "boolean" ? raw.autoInstall : null,
    held: raw.held === true,
    installsOnQuit: raw.installsOnQuit === true,
    installFailedAt:
      typeof raw.installFailedAt === "number" && Number.isFinite(raw.installFailedAt)
        ? raw.installFailedAt
        : null,
    autoInstallsAt: oneOf(raw.autoInstallsAt, AUTO_INSTALLS_AT),
  };
}

function progressPercent(downloaded: unknown, total: unknown): number | null {
  if (
    typeof downloaded !== "number" || !Number.isFinite(downloaded) || downloaded < 0 ||
    typeof total !== "number" || !Number.isFinite(total) || total <= 0
  ) return null;
  return Math.min(100, Math.floor((downloaded * 100) / total));
}

/**
 * Ask the shell where the update flow is.
 *
 * Null outside the app — a development server, the render check, and the interface-preview build
 * whose window is granted no command at all. The pane renders nothing in that case rather than an
 * update control with nothing behind it, which is the one thing a settings surface must never be.
 */
export async function updateState(): Promise<UpdateReport | null> {
  const shell = internals();
  if (!shell) return null;
  try {
    return reportOfPayload(await shell.invoke(STATE_COMMAND));
  } catch {
    /* An older shell without the command, or a grant that dropped it. Same answer as no shell:
       there is no update surface to draw, which is honest and is not an error to report. */
    return null;
  }
}

/** Request the action shown by the window. The shell checks that the action still applies. */
export async function updatePress(restart: boolean): Promise<void> {
  const shell = internals();
  if (!shell) return;
  await shell.invoke(PRESS_COMMAND, { restart });
}

/** Check for a release on the launch schedule and report whether one is available. */
export async function updatePoll(): Promise<void> {
  const shell = internals();
  if (!shell) return;
  await shell.invoke(POLL_COMMAND);
}

/**
 * Settings' switch: on, a verified release goes in at the next quit or launch; off, it waits for a
 * press. Rejects on a shell too old to have it.
 */
export async function updateSetAuto(on: boolean): Promise<void> {
  const shell = internals();
  if (!shell) return;
  await shell.invoke(SET_AUTO_COMMAND, { on });
}

/**
 * A send waits or a draft holds files (`true`), or nothing does: the shell starts no install
 * meanwhile, and lets a hold lapse two minutes after the last word, so the cadence renews it.
 */
export async function updateHold(waits: boolean): Promise<void> {
  const shell = internals();
  if (!shell) return;
  await shell.invoke(HOLD_COMMAND, { waits });
}

/* ── ONE REGISTRATION FOR THE PROCESS, MANY SUBSCRIBERS ────────────────────────────────────────
 * `plugin:event|listen` has no unlisten on this seam. `native.ts`'s rule — register once, from
 * a component that mounts once — is right for the sign-in screen and WRONG here: Settings →
 * About opens and closes freely, and a registration per mount would hand the shell a new
 * callback every visit, keep every previous mount's closure alive, and call all of them on
 * every transition. So a successful registration is the MODULE's and never taken back; a refused
 * one resolves the shared promise false, the latch drops, and the next subscriber tries again —
 * all of them kept, the shell's callback kept per shell, so a retry costs no second callback. */
const subscribers = new Set<(report: UpdateReport) => void>();
const handlers = new WeakMap<TauriInternals, number>();
let listening: Promise<boolean> | null = null;

async function register(): Promise<boolean> {
  const shell = internals();
  if (!shell) return false;
  let handler: number;
  try {
    handler = handlers.get(shell) ?? shell.transformCallback((payload: unknown) => {
      const report = reportOfPayload(payload);
      if (report === null) return;
      // A copy, so a subscriber that unsubscribes while being told does not disturb the walk.
      for (const show of [...subscribers]) show(report);
    });
    handlers.set(shell, handler);
  } catch {
    return false;
  }
  try {
    await shell.invoke("plugin:event|listen", {
      event: UPDATE_STATE_EVENT,
      // Every target: the shell emits to the app, and this window is the only one that listens.
      target: { kind: "Any" },
      handler,
    });
    return true;
  } catch {
    /* An older shell, or a grant that dropped the listen permission: no live updates this time.
       The pane still pulls at mount and after every press, and a later subscriber retries. */
    return false;
  }
}

/**
 * Run `show` whenever the flow moves, and hand back the way to stop.
 *
 * Never rejects on a missing shell, `native.ts`'s rule: this bundle is also loaded outside the app,
 * and a shell that is not there is not a failure — there is simply nothing to listen to. The
 * returned function is safe to call in either case and safe to call twice.
 */
export async function onUpdateState(
  show: (report: UpdateReport) => void,
): Promise<() => void> {
  subscribers.add(show);
  const attempt = (listening ??= register());
  const ok = await attempt;
  if (!ok && listening === attempt) listening = null;
  return () => {
    subscribers.delete(show);
  };
}

/**
 * Run `run` whenever the menu's Restart asks this window to save and press. One registration,
 * made by the cadence once per window. Inert with no shell; a refused listen is swallowed, and the
 * shell restarts on its own when nobody answers.
 */
export async function onRestartAsked(run: () => void): Promise<() => void> {
  return onShellAsk(UPDATE_RESTART_ASKED_EVENT, run);
}

/**
 * Run `run` whenever a quit or a close asks this window to write its open editors. Inert with no
 * shell; a refused listen is swallowed, and the shell goes on its own when nobody answers.
 */
export async function onLeaveAsked(run: () => void): Promise<() => void> {
  return onShellAsk(LEAVE_ASKED_EVENT, run);
}

/** The open editors are written: the quit or close standing goes now. Takes nothing. */
export async function leaveSaved(): Promise<void> {
  const shell = internals();
  if (!shell) return;
  await shell.invoke(LEAVE_SAVED_COMMAND);
}

async function onShellAsk(event: string, run: () => void): Promise<() => void> {
  const shell = internals();
  let live = true;
  if (shell) {
    const handler = shell.transformCallback(() => {
      if (live) run();
    });
    try {
      await shell.invoke("plugin:event|listen", { event, target: windowEventTarget(), handler });
    } catch {
      /* An older shell or a dropped grant: the shell goes on after its own bound. */
    }
  }
  return () => {
    live = false;
  };
}

/** Tests only: forget the registration so each test drives a fresh one. `omarchy.ts`'s seam. */
export function resetUpdateFeedForTests(): void {
  subscribers.clear();
  listening = null;
}

/**
 * Tests only: how many subscribers are held.
 *
 * A SEAM RATHER THAN AN ASSERTION ABOUT WHAT IS ON SCREEN, and the difference is the whole reason
 * it exists. A leaked subscriber from a closed pane still RUNS on every transition; it simply does
 * nothing visible, because the component guards its setter with a mounted flag. So a test written
 * against the rendered markup passes whether or not the subscription was released — it was, and it
 * was watched passing against a version that never released one. The count is the fact.
 */
export function subscriberCountForTests(): number {
  return subscribers.size;
}

/**
 * The one sentence the pane leads with, as a message KEY rather than a string.
 *
 * Pure, and the whole of the mapping from what the shell knows to what a person reads — so the
 * five states and the two that share one are driven by a test rather than described by a comment.
 * Keys and not sentences because the copy is translated and the decision is not.
 *
 * The order is deliberate: what is HAPPENING beats what last happened. A check running now is
 * more useful than "checked two minutes ago", and a payload waiting is more useful than either.
 */
export function updateSentenceKey(report: UpdateReport): string {
  /* THE INSTALL BEATS THE FLOW, and it has to: on a copy the shell will not check for, the flow
     stays `idle` with no check ever recorded, and "no update check has finished yet" would read
     as a fault where the truth is that this copy is updated somewhere else. */
  const managed = MANAGED_SENTENCE_KEYS[report.installKind];
  if (managed !== undefined) return managed;
  switch (report.state) {
    case "available":
      return "available";
    case "checking":
      return "checking";
    // "Nothing is installed until you agree" is true only while the switch is off.
    case "downloading":
      return report.autoInstall === true ? "downloadingAuto" : "downloading";
    // The same ready payload, after an installer that did not start: the press tries again.
    case "ready":
      if (typeof report.notStartedAt === "number") return "notStarted";
      if (report.held) return "readyHeld";
      // Its install at quit or launch failed: no quit tries it again, Restart does.
      if (typeof report.installFailedAt === "number") return "autoFailed";
      return report.installsOnQuit ? "readyOnQuit" : "ready";
    case "failed":
      return report.downloadFailed ? "downloadFailed" : "failed";
    // `idle` and `unknown` are both "nothing in flight", and what is worth saying then is what the
    // last check found. A shell one version ahead in a state this bundle cannot name still has a
    // true last result to report, which is why `unknown` lands here rather than on its own line.
    default:
      switch (report.lastResult) {
        case "upToDate":
          return "upToDate";
        case "refused":
          return "refused";
        case "failed":
          return "failed";
        // `offered` with nothing in flight means a check found something and the flow has since
        // gone quiet — a deferred payload, or a download that ended. There is nothing true to
        // claim about currency, so the pane says what it can: it has not been established.
        default:
          return "unchecked";
      }
  }
}

/**
 * What the button says, as a message key — or null when there is nothing to press.
 *
 * `canCheck` and `canInstall` come from the shell's own `Flow::press`, so this cannot offer a
 * press the menu item has disabled. Both false is a check or a download already running, and the
 * honest control then is a disabled one rather than a live button that does nothing.
 */
export function updateButtonKey(report: UpdateReport): string | null {
  if (report.canInstall) return "restart";
  if (report.canCheck) return report.state === "available" ? "lineUpdateAction" : "check";
  return null;
}

/** The sentence under the install switch: what the shell will do on this copy, never more. */
export function autoSentenceKey(report: Pick<UpdateReport, "autoInstall" | "autoInstallsAt">): string {
  if (report.autoInstall !== true) return "autoOff";
  switch (report.autoInstallsAt) {
    case "quitOrLaunch":
      return "autoOn";
    case "restart":
      return "autoOnRestart";
    default:
      return "autoOnQuit";
  }
}

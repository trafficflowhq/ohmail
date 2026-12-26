/**
 * SETTINGS → ABOUT → UPDATES — the app's own update, where a person can find it. On a tiling
 * Wayland compositor this app draws no menu bar (`src-tauri/src/frame.rs`), so "Check for
 * Updates…" was unreachable there — an update affordance that exists on some desktops is not
 * one. THE SAME FLOW, NOT A SECOND ONE: everything reads the shell's `report` and every press
 * goes to `update_press`, the menu item's own function, so the pane cannot offer a press the
 * bar has disabled, install anything unverified, or name a feed, a version or a file; the
 * button's enablement is the shell's `Flow::press`, carried over verbatim. IT SAYS THE TRUE
 * THING: an up-to-date client and one that REFUSED an update whose version it could not
 */

/*
 * confirm are both idle, and "ohmail is up to date" is a lie in the second case — precisely
 * the refusal that must not read as "you're fine". It renders as a subhead plus ONE row
 * inside the About pane (`SettingsSubhead`, `SettingsRow`, `Button`), no layout of its own;
 * the copy is its own namespace (`update`).
 */

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useTranslations } from "next-intl";
import { Button, Switch } from "@ohmail/ui/base";
import { SettingActs, SettingLine, SettingNote, SettingsSheet } from "@ohmail/ui/mail";

import { flushBeforeRestart, restartHold, subscribeRestartHold } from "@ohmail/app-logic/doors/app-update";
import { agoStamp } from "../../webapp/app/shell/format.js";
import { useWindowReturn } from "./window-return.js";
import {
  autoSentenceKey,
  onUpdateState,
  SELF_INSTALLING_KINDS,
  updateButtonKey,
  updateManagedElsewhere,
  updatePress,
  updateSentenceKey,
  updateSetAuto,
  updateState,
  type UpdateReport,
} from "./update.js";

/**
 * Follow the update flow: ask at mount, then listen — and let go on unmount. BOTH halves, for
 * `mailto_claim`'s cold-start reason: the launch check runs before this bundle's scripts do,
 * so a pane that only listened would open blank after the one transition it cared about.
 * THIS COMPONENT MOUNTS MANY TIMES — Settings → About opens and closes freely — so the
 * subscription must be releasable; `update.ts` keeps the SHELL-side registration to one for
 * the process's life and hands back an ordinary unsubscribe. The `alive` flag guards a
 * different window: the pull that may still be in flight when the pane closes.
 */
function useUpdateReport(): {
  report: UpdateReport | null;
  press: () => Promise<void>;
  setAuto: (on: boolean) => Promise<void>;
} {
  const [report, setReport] = useState<UpdateReport | null>(null);
  /* Is this component still on screen? For the PRESS only — the subscription below tracks its own
     cancellation per effect run, for the reason that comment gives. */
  const mounted = useRef(true);
  /* HOW MANY PUSHED REPORTS HAVE LANDED. The pull and the push race, and the push can win:
     `update_state` snapshots the flow when the command runs in the shell, and a transition
     emitted a moment later can be delivered to this window BEFORE the invoke's response comes
     back. Applying that response then puts a state the app has already left back on screen — and
     since the newer state was the last one announced, nothing would correct it. So a pull applies
     only if no event arrived while it was in flight. A counter and not a timestamp: the question
     is "did anything land", and clocks are not needed to answer it. */
  const pushes = useRef(0);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    /* CANCELLATION IS PER EFFECT RUN, and a shared ref will not do — this was a real defect
       rather than a precaution. `StrictMode` (this app's root, `main.tsx`) replays the effect:
       setup, cleanup, setup. With a shared "am I mounted" flag the SECOND setup sets it back to
       true, so the FIRST setup's continuation — still awaiting its registration — believes it is
       live, stores its release in a closure whose cleanup has already run, and leaves a
       subscriber nothing will ever remove. One leaked setter per visit to Settings, in the exact
       build a developer is looking at. A local `let` belongs to one run and cannot be revived by
       the next. */
    let cancelled = false;
    let off: (() => void) | null = null;
    void (async () => {
      // Listen FIRST, then ask: a transition between the two is then heard through the listener
      // instead of falling between them. `omarchy.ts` orders its own feed the same way.
      const release = await onUpdateState((next) => {
        if (cancelled) return;
        pushes.current += 1;
        setReport(next);
      });
      // Cancelled while the registration was in flight: release it here, because the cleanup that
      // would have has already run.
      if (cancelled) {
        release();
        return;
      }
      off = release;
      const at = pushes.current;
      const now = await updateState();
      if (!cancelled && now !== null && pushes.current === at) setReport(now);
    })();
    return () => {
      cancelled = true;
      off?.();
    };
  }, []);

  /**
   * Press, then RE-READ — and the re-read is the important half. Two ways a press produces no
   * event at all: the invoke REJECTS (an older shell, a dropped grant), and the shell's own
   * `Press::Nothing` — a press that raced the flow moving under it, changing nothing and
   * announcing nothing. In both, the button is already marked busy and nothing would un-mark
   * it: "Working…" until the pane was closed and reopened. Asking for the state afterwards
   * answers every case and cannot go stale — it reads the flow as it is now; the report set
   * is a fresh object, so the effect that clears `busy` fires even when nothing changed.
   */
  const reRead = useCallback(async (at: number) => {
    const now = await updateState();
    // …unless the shell already announced something newer while the read was in flight, in which
    // case what is on screen is ahead of what came back and must stay.
    if (mounted.current && now !== null && pushes.current === at) setReport(now);
  }, []);

  const press = useCallback(async () => {
    const at = pushes.current;
    try {
      // A press that installs restarts the app: an open editor's words are written first.
      const restart = report?.canInstall === true;
      if (restart) await flushBeforeRestart();
      if (!restart || restartHold() === null) await updatePress(restart);
    } catch {
      /* The shell refused the press. The re-read below is what the person sees. */
    }
    await reRead(at);
  }, [report, reRead]);

  const setAuto = useCallback(async (on: boolean) => {
    const at = pushes.current;
    try {
      await updateSetAuto(on);
    } catch {
      /* Not taken: the re-read shows the switch where the shell still has it. */
    }
    await reRead(at);
  }, [reRead]);

  return { report, press, setAuto };
}

/**
 * The pane. Renders NOTHING when the shell answered nothing — a development server, the render
 * check, or the interface-preview build whose window is granted no command at all. An update
 * control with nothing behind it is the one thing a settings surface must never be.
 */
export function DesktopUpdate() {
  const t = useTranslations("update");
  const { report, press, setAuto } = useUpdateReport();
  // Which hold the shell's `held` stands for: the window knows, the shell does not.
  const hold = useSyncExternalStore(subscribeRestartHold, restartHold, () => null);
  const [busy, setBusy] = useState(false);
  const [switching, setSwitching] = useState(false);

  // The button un-busies on the next report rather than on a timer: the shell emits on every
  // transition, so the state that arrives IS the answer to the press.
  useEffect(() => {
    setBusy(false);
    setSwitching(false);
  }, [report]);

  /* THE AGE IS A FUNCTION OF Date.now(), and nothing else re-rendered this pane: ten minutes
     away and back on focus still read "just now". A tick counter forces the render; the
     formatter's own Date.now() then tells the truth. No check runs and the shell is not read —
     and where the copy is managed elsewhere there is no age line to refresh. */
  const [, setTick] = useState(0);
  useWindowReturn(() => {
    if (report !== null && report.lastCheckedAt !== null && !updateManagedElsewhere(report)) {
      setTick((n) => n + 1);
    }
  });

  if (report === null) return null;

  const key = updateSentenceKey(report);
  const sentence = t(key === "readyHeld" && hold === "files" ? "readyHeldFiles" : key, {
    version: report.version,
    offered: report.offered ?? report.version,
  });
  const buttonKey = updateButtonKey(report);
  const checked =
    report.lastCheckedAt === null
      ? t("neverChecked")
      : t("lastChecked", { when: agoStamp(new Date(report.lastCheckedAt).toISOString(), Date.now()).rel });

  /* NO CONTROL AT ALL ON A COPY SOMETHING ELSE UPDATES. A `.deb`, an `.rpm` or a Flatpak install
     cannot replace its own files, so the shell never asks the feed for one — a "Check now" there
     would be a button whose only honest state is disabled, sitting beside a sentence that has
     already said where to go. The three that CAN install keep the control in every state,
     disabled while a check runs (`updateButtonKey`). */
  const managed = updateManagedElsewhere(report);
  /* THE SWITCH, only where it means something: on a copy that replaces its own files, and from a
     shell that says where it stands and when it installs. A shell that does not say keeps today's
     pane. Its sentence is what the shell will do here (`autoSentenceKey`). */
  const switchable =
    report.autoInstall !== null &&
    report.autoInstallsAt !== null &&
    SELF_INSTALLING_KINDS.includes(report.installKind);

  const ready = report.state === "ready" || report.canInstall;
  const refused = key === "failed" || key === "downloadFailed" || key === "refused" || key === "notStarted" || key === "autoFailed";
  const working = report.state === "checking" || report.state === "downloading";
  const pressButton = !managed ? (
    <Button
      kind={ready ? "ink" : "quiet"}
      size={ready ? undefined : "s"}
      disabled={buttonKey === null || busy}
      onPress={() => {
        setBusy(true);
        void press();
      }}
    >
      {busy ? t("working") : t(buttonKey ?? (ready ? "restart" : "check"))}
    </Button>
  ) : null;

  return (
    <SettingsSheet title={t("subhead")} hot={ready || refused || working}>
      {!managed ? <SettingNote warn={refused} busy={working} said={ready}>{sentence}</SettingNote> : null}
      <SettingLine label={t("version")} value={report.version} />
      {managed ? (
        <SettingNote>{sentence}</SettingNote>
      ) : (
        <SettingLine label={t("checked")} value={checked}>
          {ready ? null : pressButton}
        </SettingLine>
      )}
      {ready && pressButton ? <SettingActs>{pressButton}</SettingActs> : null}
      {switchable ? (
        <SettingLine label={t("autoLabel")} description={t(autoSentenceKey(report))}>
          <Switch
            on={report.autoInstall === true}
            disabled={switching}
            label={t("autoLabel")}
            onChange={(on) => {
              setSwitching(true);
              void setAuto(on);
            }}
          />
        </SettingLine>
      ) : null}
    </SettingsSheet>
  );
}

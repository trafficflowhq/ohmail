import { AI_NAMESPACE } from "../ai/namespace.js";
import { useContext, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  actionSettingsPresses,
  isActionSettings,
  needsActionExclusionOf,
  setActionSwitch,
  useActionReturns,
  type ActionEdit,
  type ActionSettings,
} from "@ohmail/app-logic/action";
import { UNDO_MS } from "@ohmail/app-logic/press/undo-window";
import { Button, Field } from "@ohmail/ui/base";
import { SettingActs, SettingLine, SettingNote, SettingsSheet } from "@ohmail/ui/mail";
import { useSyncedActionSettings } from "../../action/wire.js";
import { FrameContext } from "../../frame/commands.js";
import type { FrameApi } from "../../frame/contract.js";
import { usePressWhereOn } from "../../frame/room.js";
import { usePlaceLabel } from "../../place-list/own.js";
import { dayStamp } from "@ohmail/app-logic/text/format";
import { useLocale, useText, useTimeZone } from "../../text/index.js";
import type { ScreenerNeedsAction } from "../screener/model.js";
import { SCREENER_NAMESPACE } from "../screener/namespace.js";
import "../screener/learning-controls.css";
import "./needs-action.css";

/**
 * ACTION, its own section of Settings after the Screener: one switch (off until turned on) and the one line of where
 * it checks; once on, a second switch for Screened out (off by default: many more checks, rarely a find) and, on the
 * Cloud, the price. Then the senders it never checks: one typed by hand, or one Not action taught (said under it). A
 * sender is added by typing a domain or an address, or by one press on a sender checked lately; × takes it off.
 * Without AI the line says why and nothing under it stands.
 *
 * Off sends every letter in Action back to where it came from, at once on this device: one report says how many
 * and where, and its Undo turns the switch back on with every letter. An exclusion by hand sends that sender's
 * letters back the same way.
 */
export function NeedsActionSheet({
  needsAction,
  usage,
}: {
  readonly needsAction: ScreenerNeedsAction;
  usage?: import("@ohmail/wire").MonthlyAiUsage;
}) {
  const t = useText(SCREENER_NAMESPACE);
  const descriptionId = useId();
  const screenedNoteId = useId();
  /* The account the switch is heard for; none where the sheet is drawn alone. */
  const frame = useContext(FrameContext)?.api ?? null;
  const scope = frame?.host.session.scope ?? null;
  const press = usePressWhereOn();
  const { standing, settle } = useActionReturns();
  const where = usePlacesWord();
  const { view, busy, failed, change } = useActionSettings(needsAction, scope);
  const [typed, setTyped] = useState("");
  const [invalid, setInvalid] = useState(false);
  const offReport = useRef<AbortController | null>(null);
  const report = actionReport(t("needsAction.undo"), press, frame);
  const { turn, exclude, include } = actionSettingsPresses({
    change,
    settle,
    standing,
    report,
    offReport,
    words: {
      off: (count, places) =>
        count === 0
          ? t("needsAction.offEmptyReport")
          : t("needsAction.offReport", { count, places: where(places) }),
      excluded: t("needsAction.excludedReport"),
      removed: t("needsAction.includedReport"),
    },
  });
  const unavailable = view?.aiUnavailable ?? (view?.aiEnabled === false ? "disabled" : null);
  const on = view?.on === true && unavailable === null;
  const add = () => {
    const value = typed.trim();
    if (!value || busy) return;
    if (needsActionExclusionOf(value) === null) {
      setInvalid(true);
      return;
    }
    // Clear only if the field still holds what was submitted; a next sender typed meanwhile stays.
    exclude(value, () => setTyped((current) => (current === typed ? "" : current)));
  };
  return (
    <>
      <SettingsSheet>
        {failed ? <SettingNote warn>{t("needsAction.failed")}</SettingNote> : null}
        {view ? (
          <>
            <SettingLine
              label={t("needsAction.switch")}
              describedBy={descriptionId}
              toggle={{ on: view.on, onChange: turn }}
              off={busy || (unavailable !== null && !view.on)}
            />
            <SettingNote id={descriptionId}>
              {t(
                unavailable === "no_model"
                  ? "needsAction.noModel"
                  : unavailable === "no_model_here"
                    ? "needsAction.noModelHere"
                    : unavailable === "disabled"
                      ? "needsAction.aiDisabled"
                      : "needsAction.description",
              )}
            </SettingNote>
            {!usage && unavailable === "disabled" && needsAction.openAiSettings ? (
              <SettingActs>
                <Button kind="quiet" size="s" onPress={needsAction.openAiSettings}>
                  {t("needsAction.openAiSettings")}
                </Button>
              </SettingActs>
            ) : null}
            {on ? (
              <>
                <SettingLine
                  label={t("needsAction.screened")}
                  describedBy={screenedNoteId}
                  toggle={{
                    on: view.screened === true,
                    onChange: (enabled) => change({ kind: "screened", enabled }),
                  }}
                  off={busy}
                />
                <SettingNote id={screenedNoteId}>{t("needsAction.screenedNote")}</SettingNote>
                {needsAction.metered ? <SettingNote>{t("needsAction.price")}</SettingNote> : null}
              </>
            ) : null}
            {usage && needsAction.openAiSettings ? (
              <ActionUsage usage={usage} open={needsAction.openAiSettings} />
            ) : null}
          </>
        ) : null}
      </SettingsSheet>
      {view?.on ? (
        <ExcludedList
          view={view}
          busy={busy}
          typed={typed}
          invalid={invalid}
          setTyped={(value) => {
            setTyped(value);
            setInvalid(false);
          }}
          add={add}
          pick={(value) => exclude(value)}
          remove={include}
        />
      ) : null}
    </>
  );
}

/** Through the room's one undo door where a room is on (`z` takes it back), else the frame's report. */
function actionReport(
  undoWord: string,
  press: ReturnType<typeof usePressWhereOn>,
  frame: Pick<FrameApi, "report"> | null,
) {
  return (said: string, undo?: () => void, signal?: AbortSignal) => {
    const options =
      undo || signal
        ? { signal, ...(undo ? { action: undoWord, onAction: undo, duration: UNDO_MS } : {}) }
        : undefined;
    if (press !== null) press.undoToast(said, options && { ...options, undo: true });
    else frame?.report(said, options);
  };
}

/** The Action checks this period, as a press that opens the AI settings. */
function ActionUsage({ usage, open }: { usage: import("@ohmail/wire").MonthlyAiUsage; open: () => void }) {
  const ai = useText(AI_NAMESPACE);
  const locale = useLocale();
  const zone = useTimeZone();
  const amounts = usage.amounts;
  const count = (amounts?.action ?? 0) + (amounts?.actionStreams ?? 0) + (amounts?.actionScreened ?? 0);
  return (
    <SettingActs>
      <Button wrap kind="quiet" size="s" onPress={open}>
        {usage.metered && usage.since
          ? ai("actionSince", { count, date: dayStamp(usage.since, locale, zone) })
          : ai(usage.metered ? "actionSpent" : "actionCalls", { count })}
      </Button>
    </SettingActs>
  );
}

/**
 * The section's settings as the server last answered them, and its one change at a time (also for a second Enter
 * that comes before the field has drawn the first). Each answer is what the sidebar, the dock and the circle hear.
 */
function useActionSettings(needsAction: ScreenerNeedsAction, scope: string | null) {
  const [view, setView] = useState<ActionSettings | null>(null);
  const [busy, setBusy] = useState(false);
  const saving = useRef<ActionEdit | null>(null);
  const revision = useRef(0);
  const pendingSync = useRef(false);
  const [refresh, setRefresh] = useState(0);
  const [failed, setFailed] = useState(false);
  const read = needsAction.read;
  const synced = useSyncedActionSettings();
  useEffect(() => {
    setView(null);
  }, [scope]);
  useEffect(() => {
    setBusy(false);
    return () => {
      saving.current = null;
      pendingSync.current = false;
    };
  }, [read, scope]);
  useEffect(() => {
    if (saving.current) {
      pendingSync.current = true;
      return;
    }
    const started = revision.current;
    let active = true;
    void read().then(
      (next) => {
        if (!active || started !== revision.current) return;
        if (!isActionSettings(next)) {
          setFailed(true);
          return;
        }
        setFailed(false);
        setView(next);
        if (scope !== null) setActionSwitch(scope, next.on, next.excluded.length);
      },
      () => {
        if (active && started === revision.current) setFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [read, scope, synced, refresh]);
  const change = (edit: ActionEdit, after?: (next: ActionSettings) => void) => {
    if (saving.current) return;
    revision.current++;
    saving.current = edit;
    setBusy(true);
    setFailed(false);
    void needsAction
      .change(edit)
      .then(
        (next) => {
          if (saving.current !== edit) return;
          if (!isActionSettings(next)) {
            setFailed(true);
            return;
          }
          if (!pendingSync.current) {
            setView(next);
            if (scope !== null) setActionSwitch(scope, next.on, next.excluded.length);
          }
          after?.(next);
        },
        () => {
          if (saving.current === edit) setFailed(true);
        },
      )
      .finally(() => {
        if (saving.current !== edit) return;
        saving.current = null;
        setBusy(false);
        if (pendingSync.current) {
          pendingSync.current = false;
          setRefresh((value) => value + 1);
        }
      });
  };
  return { view, busy, failed, change };
}

/** The places letters went back to, in the person's words, joined as a sentence joins them: "News and Receipts". */
function usePlacesWord(): (places: readonly string[]) => string {
  const place = useText("place");
  const label = usePlaceLabel();
  const locale = useLocale();
  return useMemo(() => {
    const list = new Intl.ListFormat(locale === "en" ? "en-GB" : locale, { type: "conjunction" });
    return (places) => list.format(places.map((p) => (place.has(p) ? place(p) : label(p))));
  }, [place, label, locale]);
}

function ExcludedList({
  view,
  busy,
  typed,
  invalid,
  setTyped,
  add,
  pick,
  remove,
}: {
  readonly view: ActionSettings;
  readonly busy: boolean;
  readonly typed: string;
  readonly invalid: boolean;
  readonly setTyped: (value: string) => void;
  readonly add: () => void;
  readonly pick: (value: string) => void;
  readonly remove: (value: string) => void;
}) {
  const t = useText(SCREENER_NAMESPACE);
  const locale = useLocale();
  const keys = useRemoveKeys(view.excluded, busy);
  const recent = view.recent.filter((r) => !view.excluded.some((e) => e.value === r));
  return (
    <SettingsSheet title={t("needsAction.excluded")} aside={view.excluded.length.toLocaleString(locale)}>
      {view.excluded.length === 0 ? <SettingNote>{t("needsAction.excludedEmpty")}</SettingNote> : null}
      {view.excluded.map((sender, i) => (
        <SettingLine
          key={sender.value}
          label={sender.value}
          description={sender.learned ? t("needsAction.learned") : undefined}
          dense
        >
          <Button
            kind="quiet"
            size="s"
            icon="x"
            label={t("needsAction.remove", { value: sender.value })}
            disabled={busy}
            ref={(el) => {
              keys.buttons.current[i] = el;
            }}
            onPress={() => {
              keys.gone.current = i;
              remove(sender.value);
            }}
          />
        </SettingLine>
      ))}
      {/* The exclusions are the account's: one list for every mailbox, said where the list ends. */}
      <SettingNote afterAction>{t("needsAction.excludedEverywhere")}</SettingNote>
      <div className="na-add">
        <Field
          label={t("needsAction.add")}
          placeholder={t("needsAction.addPlaceholder")}
          value={typed}
          refusal={invalid ? t("needsAction.invalidSender") : undefined}
          refusalAlert
          onChange={setTyped}
          onEnter={add}
          name="needs-action-exclude"
          maxLength={254}
          ref={keys.field}
        />
        <Button kind="two" size="s" disabled={busy || !typed.trim()} onPress={add}>
          {t("needsAction.addAction")}
        </Button>
      </div>
      {recent.length ? (
        <div className="na-recent">
          <h4 className="oh-text screener-learning-label">{t("needsAction.recent")}</h4>
          <SettingActs>
            {recent.map((domain) => (
              <Button
                key={domain}
                kind="two"
                size="s"
                label={t("needsAction.pick", { value: domain })}
                disabled={busy}
                onPress={() => pick(domain)}
              >
                {domain}
              </Button>
            ))}
          </SettingActs>
        </div>
      ) : null}
    </SettingsSheet>
  );
}

/**
 * After × the keys go to the sender that took its place, or to the field after the last one: never back to
 * the page. Once the change has drawn and the buttons take presses again.
 */
function useRemoveKeys(excluded: ActionSettings["excluded"], busy: boolean) {
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const field = useRef<HTMLInputElement | HTMLTextAreaElement>(null);
  const gone = useRef<number | null>(null);
  useEffect(() => {
    const at = gone.current;
    if (at === null || busy) return;
    gone.current = null;
    buttons.current.length = excluded.length;
    (at < excluded.length ? buttons.current[at] : field.current)?.focus();
  }, [excluded, busy]);
  return { buttons, field, gone };
}

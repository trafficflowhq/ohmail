/**
 * SEND LATER: when the letter should go, asked in a card. The presets the shell names (each past the floor and
 * within the files' horizon), a day and a time of the person's own (refused in words before the wire when it is
 * past or too far ahead, the night that skips the typed hour said), the zone the times are in, and, where no time
 * may stand (a forward, files a server will not keep, a file still being read), why, in place of the times.
 * Mod+Enter confirms the visible custom time. The digits take the presets, with 4 opening the custom form.
 */
import { useCallback, useEffect, useState } from "react";
import { Button, Field, FieldStack, Menu, MenuItem, MenuNote } from "@ohmail/ui/base";
import { ariaShortcut, chordKeys, useModGlyph } from "@ohmail/app-logic/keys";
import "./later.css";
import { dayValue, localInputValue } from "@ohmail/app-logic/text/format";
import {
  LATER_CHOICES,
  SCHEDULE_CHORD,
  SCHEDULE_KEY,
  laterPlan,
  type LaterRefusal,
} from "@ohmail/app-logic/write/later";
import { useText, type Text } from "../../text/index.js";
import { useWriteBeside } from "../above.js";

function refusalWords(t: Text, r: LaterRefusal): string | undefined {
  switch (r.why) {
    case "filesNotHere":
      return t("later.filesNotHere");
    case "filesUnknown":
      return t("later.unavailable");
    case "attaching":
      return t("files.still", { name: r.name, count: r.count });
  }
}

/** The card anchors its booking floor and presets to the time it opens. */
function LaterCard({
  anchor,
  onClose,
  onPick,
  forward,
  hasFiles,
  attaching,
  before,
}: {
  anchor: HTMLElement;
  onClose: () => void;
  onPick: (at: string) => void;
  forward: boolean;
  hasFiles: boolean;
  attaching: readonly string[];
  before?: () => string | null;
}) {
  const t = useText("write");
  const { later } = useWriteBeside();
  const customKey = laterChoiceKey("custom");
  const [picking, setPicking] = useState(false);
  const [openedAt] = useState(() => Date.now());
  /* The time a letter taken back to edit had: offered first, while it may still be booked. */
  const [planned] = useState(() => before?.() ?? null);
  const [typed, setTyped] = useState(() => later.seed(openedAt));
  const files = later.useFiles(true);
  const floor = later.floor(openedAt);
  const openedDay = dayValue(new Date(openedAt).toISOString());
  const custom = later.compose(typed, floor);
  const plan = laterPlan({
    openedAt,
    floor,
    forward,
    hasFiles,
    files,
    attaching,
    presets: [...(planned === null ? [] : [{ id: "before", at: planned }]), ...later.options(openedAt)],
    custom,
  });
  const pick = (at: string): void => {
    onClose();
    onPick(at);
  };
  const title = t("later.title");
  const refusal = plan.refusal === null ? undefined : refusalWords(t, plan.refusal);
  const dateField = useCallback((node: HTMLInputElement | null) => {
    node?.focus({ preventScroll: true });
  }, []);
  const handleKey = laterKeys(
    plan.refusal === null && !picking,
    picking ? (plan.custom?.at ?? null) : null,
    plan.presets,
    pick,
    () => setPicking(true),
  );
  return (
    <Menu
      open
      portal
      anchor={anchor}
      fit="whole"
      up
      onClose={onClose}
      label={title}
      kind="card"
      title={title}
      aside={t("later.zone", { zone: later.zone() })}
      onKey={(e) => {
        handleKey(e.nativeEvent);
        return e.defaultPrevented || e.nativeEvent.defaultPrevented;
      }}
    >
      {plan.refusal !== null ? (
        refusal === undefined ? null : (
          <MenuNote>{refusal}</MenuNote>
        )
      ) : picking ? (
        <LaterFields
          typed={typed}
          setTyped={setTyped}
          plan={plan}
          custom={custom}
          floor={floor}
          pick={pick}
          dateField={dateField}
          onBack={() => setPicking(false)}
        />
      ) : (
        <>
          {plan.presets.map((p) => {
            const key = laterChoiceKey(p.id);
            const label = p.id === "tomorrow" && dayValue(p.at) === openedDay ? "thisMorning" : p.id;
            return (
              <MenuItem
                key={p.id}
                note={later.label(p.at)}
                keyHint={key}
                shortcut={key}
                onPress={() => pick(p.at)}
              >
                {t(`later.${label}`)}
              </MenuItem>
            );
          })}
          <MenuItem keyHint={customKey} shortcut={customKey} onPress={() => setPicking(true)}>
            {t("later.pick")}
          </MenuItem>
        </>
      )}
    </Menu>
  );
}

const laterChoiceKey = (choice: string) =>
  Object.entries(LATER_CHOICES).find(([, value]) => value === choice)?.[0];

function LaterFields({
  typed,
  setTyped,
  plan,
  custom,
  floor,
  pick,
  dateField,
  onBack,
}: {
  typed: string;
  setTyped: (value: string) => void;
  plan: ReturnType<typeof laterPlan>;
  custom: ReturnType<typeof laterPlan>["custom"];
  floor: number;
  pick: (at: string) => void;
  dateField: (node: HTMLInputElement | null) => void;
  onBack: () => void;
}) {
  const t = useText("write");
  const { later } = useWriteBeside();
  const mod = useModGlyph();
  const [, refreshClock] = useState(0);
  const chosenAt = custom === null ? null : Date.parse(custom.at);
  const shortLeadAt =
    plan.customRefused === "past" && chosenAt !== null && chosenAt > Date.now() ? chosenAt : null;
  useEffect(() => {
    if (shortLeadAt === null) return;
    const timer = setTimeout(() => refreshClock(Date.now()), Math.max(0, shortLeadAt - Date.now()));
    return () => clearTimeout(timer);
  }, [shortLeadAt]);
  const earliest =
    shortLeadAt === null ? null : later.label(new Date(Math.ceil(floor / 60_000) * 60_000).toISOString());
  const shifted = custom?.shifted;
  const [day = "", clock = ""] = typed.split("T");
  const lastDay =
    plan.latest === null ? undefined : localInputValue(new Date(plan.latest).toISOString()).slice(0, 10);
  return (
    <form
      aria-label={t("later.pick")}
      onSubmit={(e) => {
        e.preventDefault();
        if (plan.custom !== null) pick(plan.custom.at);
      }}
    >
      <FieldStack>
        <Field
          ref={dateField}
          label={t("later.day")}
          type="date"
          max={lastDay}
          value={day}
          onChange={(d) => setTyped(`${d}T${clock}`)}
        />
        <Field
          label={t("later.time")}
          type="time"
          value={clock}
          onChange={(c) => setTyped(`${day}T${c}`)}
          refusal={
            plan.customRefused === "past"
              ? earliest === null
                ? t("later.past")
                : t("later.earliest", { when: earliest })
              : plan.customRefused === "tooFar"
                ? t("later.filesTooFar", { days: plan.horizonDays ?? 0 })
                : undefined
          }
          hint={shifted ? t("later.skipped", { booked: shifted.booked, asked: shifted.asked }) : undefined}
        />
      </FieldStack>
      <div className="write-later-actions">
        <Button
          keyHint={chordKeys(SCHEDULE_CHORD, mod).join(" ")}
          shortcut={ariaShortcut(SCHEDULE_CHORD, mod)}
          kind="ink"
          size="s"
          disabled={plan.custom === null}
          onPress={() => {
            if (plan.custom !== null) pick(plan.custom.at);
          }}
        >
          {t("later.confirm")}
        </Button>
        <Button kind="quiet" size="s" onPress={onBack}>
          {t("later.back")}
        </Button>
      </div>
    </form>
  );
}

/**
 * The card's keys, read inside it (the card keeps every key from what lies under it): Mod+Enter the visible custom time;
 * outside its fields 1 this evening, 2 the next morning preset, 3 Monday, 4 opens the custom form.
 */
function laterKeys(
  presetsVisible: boolean,
  custom: string | null,
  presets: readonly { readonly id: string; readonly at: string }[],
  pick: (at: string) => void,
  own: () => void,
): (e: KeyboardEvent) => void {
  const preset = (id: string): void => {
    const at = presets.find((p) => p.id === id)?.at;
    if (at !== undefined) pick(at);
  };
  return (e) => {
    if (e.key === SCHEDULE_KEY && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      if (custom !== null) pick(custom);
      return;
    }
    const typing = e.target instanceof HTMLInputElement;
    if (!presetsVisible || typing || e.metaKey || e.ctrlKey || e.altKey) return;
    if (!Object.hasOwn(LATER_CHOICES, e.key)) return;
    const choice = LATER_CHOICES[e.key as keyof typeof LATER_CHOICES];
    e.preventDefault();
    if (choice === "custom") own();
    else preset(choice);
  };
}

export function Later(props: {
  anchor: HTMLElement | null;
  onClose: () => void;
  onPick: (at: string) => void;
  forward: boolean;
  hasFiles: boolean;
  attaching: readonly string[];
  before?: () => string | null;
}) {
  return props.anchor === null ? null : <LaterCard {...props} anchor={props.anchor} />;
}

/**
 * SEND LATER: when the letter should go, asked in a card. The presets the shell names (each past the floor and
 * within the files' horizon), a day and a time of the person's own (refused in words before the wire when it is
 * past or too far ahead, the night that skips the typed hour said), the zone the times are in, and, where no time
 * may stand (a forward, files a server will not keep, a file still being read), why, in place of the times.
 * Mod+Enter confirms the visible custom time. The digits take the presets, with 4 opening the custom form.
 */
import { useEffect, useId, useRef, useState } from "react";
import { Button, Menu, MenuItem, MenuNote } from "@ohmail/ui/base";
import { ariaShortcut, chordKeys, useModGlyph } from "@ohmail/app-logic/keys";
import "./later.css";
import { returnDayIn } from "@ohmail/app-logic/reader";
import { useTodayFrom } from "@ohmail/app-logic/session/day-clock";
import { dayValue } from "@ohmail/app-logic/text/format";
import {
  LATER_CHOICES,
  SCHEDULE_CHORD,
  SCHEDULE_KEY,
  laterPlan,
  type LaterRefusal,
} from "@ohmail/app-logic/write/later";
import { DayField } from "../../calendar/DayField.js";
import { HourField, HourSaid, HourUnread, useHour, type Hour } from "../../calendar/HourField.js";
import { zoneCity } from "../../calendar/zone-names.js";
import { useLocale, useText, type Text } from "../../text/index.js";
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

/**
 * The card's floor and presets are worked out from the time it opens, so a press finds the moment its line showed. Only
 * their words follow the day; once a moment has passed, the card is worked out again and nothing is booked.
 */
function LaterCard({
  anchor,
  onClose,
  onPick,
  forward,
  hasFiles,
  attaching,
  narrow,
  before,
}: {
  anchor: HTMLElement;
  onClose: () => void;
  onPick: (at: string) => void;
  forward: boolean;
  hasFiles: boolean;
  attaching: readonly string[];
  /** A phone's room: the month opens from the day. Elsewhere it stands under it. */
  narrow: boolean;
  before?: () => string | null;
}) {
  const t = useText("write");
  const locale = useLocale();
  const { later } = useWriteBeside();
  const customKey = laterChoiceKey("custom");
  const [picking, setPicking] = useState(false);
  const [openedAt, setOpenedAt] = useState(() => Date.now());
  /* The time a letter taken back to edit had: offered first, while it may still be booked. */
  const [planned] = useState(() => before?.() ?? null);
  const [seed] = useState(() => later.seed(openedAt).split("T"));
  const [day, setDay] = useState(seed[0]!);
  const hour = useHour(seed[1]!);
  const files = later.useFiles(true);
  const floor = later.floor(openedAt);
  const custom = hour.clock === null ? null : later.compose(`${day}T${hour.clock}`, floor);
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
  const today = useTodayFrom(new Date(openedAt), later.zone());
  /* What is over with its day leaves; once the next morning is, the card starts anew from the clock. */
  const over = (p: { readonly at: string }) => Date.parse(p.at) <= today.getTime();
  const presets = plan.presets.filter((p) => !over(p));
  const stale = plan.presets.some((p) => p.id === "tomorrow" && over(p));
  useEffect(() => {
    if (stale) setOpenedAt(Date.now());
  }, [stale]);
  const pick = (at: string): void => {
    if (Date.parse(at) <= Date.now()) {
      setOpenedAt(Date.now());
      return;
    }
    onClose();
    onPick(at);
  };
  const title = t("later.title");
  const refusal = plan.refusal === null ? undefined : refusalWords(t, plan.refusal);
  const city = zoneCity(later.zone(), locale);
  const handleKey = laterKeys(
    plan.refusal === null && !picking,
    picking ? (plan.custom?.at ?? null) : null,
    presets,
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
      aside={city === null ? t("later.zone", { zone: later.zone() }) : t("later.zoneCity", { city })}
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
          day={day}
          onDay={setDay}
          hour={hour}
          narrow={narrow}
          plan={plan}
          custom={custom}
          floor={floor}
          pick={pick}
          onBack={() => setPicking(false)}
        />
      ) : (
        <>
          <LaterPresets presets={presets} today={today} pick={pick} />
          <MenuItem keyHint={customKey} shortcut={customKey} onPress={() => setPicking(true)}>
            {t("later.pick")}
          </MenuItem>
        </>
      )}
    </Menu>
  );
}

/** The named times. The next morning is this one's from midnight on; the moment booked stays. */
function LaterPresets({
  presets,
  today,
  pick,
}: {
  presets: ReturnType<typeof laterPlan>["presets"];
  today: Date;
  pick: (at: string) => void;
}) {
  const t = useText("write");
  const { later } = useWriteBeside();
  return presets.map((p) => {
    const key = laterChoiceKey(p.id);
    const morning = p.id === "tomorrow" && returnDayIn(p.at, today, later.zone()) === "thisMorning";
    return (
      <MenuItem key={p.id} note={later.label(p.at)} keyHint={key} shortcut={key} onPress={() => pick(p.at)}>
        {t(`later.${morning ? "thisMorning" : p.id}`)}
      </MenuItem>
    );
  });
}

const laterChoiceKey = (choice: string) =>
  Object.entries(LATER_CHOICES).find(([, value]) => value === choice)?.[0];

/** A time of one's own: the day and its hour on one line, the month under them. Nothing here sends but its button. */
function LaterFields({
  day,
  onDay,
  hour,
  narrow,
  plan,
  custom,
  floor,
  pick,
  onBack,
}: {
  day: string;
  onDay: (day: string) => void;
  hour: Hour;
  narrow: boolean;
  plan: ReturnType<typeof laterPlan>;
  custom: ReturnType<typeof laterPlan>["custom"];
  floor: number;
  pick: (at: string) => void;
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
  const dayOf = (at: number) => dayValue(new Date(at).toISOString());
  const slot = useRef<HTMLButtonElement>(null);
  useEffect(() => slot.current?.focus({ preventScroll: true }), []);
  const said = useId();
  const refusal =
    plan.customRefused === "past"
      ? earliest === null
        ? t("later.past")
        : t("later.earliest", { when: earliest })
      : plan.customRefused === "tooFar"
        ? t("later.filesTooFar", { days: plan.horizonDays ?? 0 })
        : plan.customRefused === "overAYear"
          ? t("later.overAYear")
          : null;
  const hint = shifted ? t("later.skipped", { booked: shifted.booked, asked: shifted.asked }) : null;
  return (
    <div role="group" aria-label={t("later.pick")} className="write-later">
      <DayField
        slot={slot}
        label={t("later.day")}
        standing={!narrow}
        today={dayOf(Date.now())}
        min={dayOf(floor)}
        max={dayOf(plan.latest)}
        value={day}
        onPick={onDay}
        onRest={onDay}
        beside={
          <HourField
            label={t("later.time")}
            hour={hour}
            refused={refusal !== null}
            describedBy={hour.unread || refusal !== null || hint !== null ? said : undefined}
          />
        }
      />
      {hour.unread ? (
        <HourUnread id={said} />
      ) : refusal !== null ? (
        <HourSaid id={said} refused>
          {refusal}
        </HourSaid>
      ) : hint !== null ? (
        <HourSaid id={said}>{hint}</HourSaid>
      ) : null}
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
    </div>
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
    // An open word belongs to the input method, its Enter too: some report the key code alone.
    if (e.isComposing || e.keyCode === 229) return;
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
  /** A phone's room: the month opens from the day. Elsewhere it stands under it. */
  narrow: boolean;
  before?: () => string | null;
}) {
  return props.anchor === null ? null : <LaterCard {...props} anchor={props.anchor} />;
}

/**
 * RESURFACE: WHEN. The chooser of today's reader in the new design's menu: the time, visible before any choice;
 * Now (a state, not a date); This morning, Today or Tomorrow, whichever the booking is, and Next week, each naming the
 * day and the hour it books; Pick a date, a month floored at the first day the time is still ahead; Cancel. A dated
 * answer books the moment its line names, also where the day has turned since; a moment that has passed meanwhile is
 * not booked, and the lines are drawn again from the clock (the horizons of `@ohmail/app-logic/reader`, in the reader's
 * zone). The time starts at the account's stored hour where one is handed, else the product's.
 */
import { useEffect, useId, useRef, useState, type ComponentProps } from "react";
import { cycleTab, Menu, MenuItem, MenuRule } from "@ohmail/ui/base";
import {
  dayAtIn,
  dayValueIn,
  DEFAULT_RESURFACE_TIME,
  firstDayAtIn,
  horizonDay,
  readerZone,
  resurfaceClock,
  resurfaceHorizonsIn,
  type ResurfaceHorizon,
} from "@ohmail/app-logic/reader";
import { clockTimeAt } from "@ohmail/app-logic/calendar";
import { useTodayFrom } from "@ohmail/app-logic/session/day-clock";
import { MonthPicker } from "../../calendar/MonthPicker.js";
import { HourField, HourUnread, useHour, type Hour } from "../../calendar/HourField.js";
import { useLocale, useText } from "../../text/index.js";
import { ReturnLine } from "./ReturnLine.js";

const pad = (n: number) => String(n).padStart(2, "0");

/* The next whole hour after `fresh`, read back off the clock: a swallowed one is proposed as what it becomes. */
const nextWholeHour = (fresh: Date, zone: string) =>
  firstDayAtIn(fresh, `${pad((parseInt(clockTimeAt(fresh.getTime(), zone), 10) + 1) % 24)}:00`, zone).time;

/** The stored or product hour as the field shows it. */
function hhmm(stored: string | null | undefined): string {
  const { hour, minute } = resurfaceClock(stored);
  return `${pad(hour)}:${pad(minute)}`;
}

type MenuAnchor = ComponentProps<typeof Menu>["anchor"];

/* Tab walks the time field with the choices inside the menu; a plain Tab must not close it. */
const tabKeys: NonNullable<ComponentProps<typeof Menu>["onKey"]> = (event) => {
  if (event.key !== "Tab") return false;
  cycleTab(event, event.currentTarget);
  return true;
};

/* A dated choice with an unread time books nothing: the menu stays, and focus comes back to the time for the fix. */
const refuseDated = (hour: Hour) => {
  hour.leave();
  hour.inputRef?.current?.focus({ preventScroll: true });
};

interface ResurfaceMenuProps {
  phone: boolean;
  open: boolean;
  onClose: () => void;
  anchor: MenuAnchor;
  returnFocus?: HTMLElement;
  /** How many picked rows the answer is for; absent, it is for the open letter. */
  count?: number;
  /** The answer: an instant, or null for now. False where nothing was booked. */
  act: (when: string | null) => boolean | void;
  /** The account's resurface time (`HH:MM`), where the host hands it. */
  stored?: string | null;
  /** Keeps another hour for next time; null where nothing can be kept. */
  store?: ((hhmm: string) => Promise<unknown>) | null;
}

export function ResurfaceMenu({
  phone,
  open,
  onClose,
  anchor,
  returnFocus,
  count,
  act,
  stored,
  store,
}: ResurfaceMenuProps) {
  const t = useText("reader");
  const title = count === undefined ? t("verb.resurface") : t("resurface.several", { count });
  const menu = { portal: phone, open, onClose, onKey: tabKeys, anchor, returnFocus, title, up: true };
  const locale = useLocale();
  const standing = hhmm(stored ?? DEFAULT_RESURFACE_TIME);
  const typed = useHour(standing);
  const setHour = typed.set;
  /* What the lines and the floor are worked out from: read as the menu opens, with another hour, and where a moment on
     screen had passed at its press. Nothing else moves them, so a press finds the line it was aimed at. */
  const [now, setNow] = useState(() => new Date());
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setNow(new Date());
  }
  const [stage, setStage] = useState<"choices" | "picker" | "back">("choices");
  const pick = useRef<HTMLButtonElement | null>(null);
  const landing = stage === "back" ? pick : undefined;
  /* Whether this opening picked an hour: an untouched menu never re-saves the hour it shows. */
  const [touched, setTouched] = useState(false);
  const hour: Hour = {
    ...typed,
    set: (next) => {
      setNow(new Date());
      setTouched(true);
      setHour(next);
    },
  };
  /* The hour every answer is minted at. Where none can be read, nothing is booked and no answer names one. */
  const at = hour.clock ?? standing;
  const zone = readerZone();
  useEffect(() => {
    if (open) return;
    setStage("choices");
    setTouched(false);
    setHour(standing);
  }, [open, standing, setHour]);

  const answer = (when: string | null) => {
    onClose();
    return act(when) !== false;
  };
  /*
   * The moment on screen, while it is still ahead. Once booked, and only then, an hour that is not the stored one is
   * kept for next time: the letter was the ask, so a refused write leaves it booked, and one that was not booked keeps
   * no hour. An untouched time is no decision, and Now is a state the time does not apply to.
   */
  const dated = (shown: ResurfaceHorizon) => {
    if (hour.clock === null) {
      refuseDated(hour);
      return;
    }
    if (Date.parse(shown.iso) <= Date.now()) {
      setNow(new Date());
      return;
    }
    if (!answer(shown.iso) || !store || !touched || at === standing) return;
    store(at).catch((err: unknown) => console.warn("the resurface time was not stored", err));
  };
  const { tomorrow, nextWeek } = resurfaceHorizonsIn(now, at, zone);
  const timed = hour.clock !== null;
  if (stage === "picker")
    return (
      <PickDay
        menu={menu}
        hour={hour}
        now={now}
        at={at}
        onPick={(id) => {
          const horizon = dayAtIn(id, at, zone);
          /* Only a moment still ahead is an answer. A lapsed hour keeps the picker open and proposes the next
             whole one; the floor is read from the clock again, and the person presses again. */
          const fresh = new Date();
          if (hour.clock === null || Date.parse(horizon.iso) > fresh.getTime()) {
            dated(horizon);
            return;
          }
          hour.set(nextWholeHour(fresh, zone));
        }}
        onBack={() => setStage("back")}
      />
    );
  return (
    <Menu {...menu} label={title} initialFocus={landing} initialFocusOnTouch={false}>
      <ResurfaceTime hour={hour} />
      <MenuItem onPress={() => answer(null)}>{t("resurface.now")}</MenuItem>
      <ReturnLine
        horizon={tomorrow}
        now={now}
        timed={timed}
        onPress={() => dated(tomorrow)}
        onPast={setNow}
      />
      {nextWeek ? (
        <MenuItem
          note={timed ? horizonDay(nextWeek, zone, locale) : undefined}
          onPress={() => dated(nextWeek)}
        >
          {t("resurface.nextWeek")}
        </MenuItem>
      ) : null}
      <MenuItem ref={pick} onPress={() => setStage("picker")}>
        {t("resurface.pick")}
      </MenuItem>
      <MenuRule />
      <MenuItem onPress={onClose}>{t("resurface.cancel")}</MenuItem>
    </Menu>
  );
}

/** Pick a date: a month to find the day in, floored at the first day the time is still ahead; the keys open on that day. */
function PickDay({
  menu,
  hour,
  now,
  at,
  onPick,
  onBack,
}: {
  menu: Omit<ComponentProps<typeof Menu>, "label" | "children">;
  hour: Hour;
  /** The moment the menu's lines were worked out from, and the hour an answer is minted at. */
  now: Date;
  at: string;
  onPick: (day: string) => void;
  onBack: () => void;
}) {
  const t = useText("reader");
  const zone = readerZone();
  const { clock } = hour;
  /* The day turns with midnight while the month stands open; the first day to press is the first the time is still ahead. */
  const seen = useTodayFrom(now, zone);
  const floor = dayValueIn(firstDayAtIn(seen, at, zone).iso, zone);
  const today = dayValueIn(seen.toISOString(), zone);
  return (
    <Menu {...menu} label={t("resurface.pick")}>
      <ResurfaceTime hour={hour} />
      <MonthPicker
        today={today}
        value={null}
        min={floor}
        note={clock === null ? undefined : (day) => dayAtIn(day, clock, zone).time}
        onPick={onPick}
      />
      <MenuRule />
      <MenuItem onPress={onBack}>{t("resurface.back")}</MenuItem>
    </Menu>
  );
}

function ResurfaceTime({ hour }: { hour: Hour }) {
  const t = useText("reader");
  const said = useId();
  return (
    <div className="rd-resurface-at">
      <span className="rd-resurface-word" aria-hidden="true">
        {t("resurface.time")}
      </span>
      <HourField label={t("resurface.time")} hour={hour} describedBy={hour.unread ? said : undefined} />
      {hour.unread ? <HourUnread id={said} /> : null}
    </div>
  );
}

import type { MouseEventHandler, ReactNode, Ref } from "react";
import { Button } from "../../base/Primitives/Button.js";
import { Dot } from "../../base/Primitives/Dot.js";
import { wordsBeforeDot } from "../../base/Primitives/EndDot.js";
import type { IconName } from "../../icons/Icon.js";
import { preventRepeatedEnter } from "../../base/Overlays/composing-key.js";
import "./calendar-head.css";

interface Way {
  label: string;
  title?: string;
  shortcut?: string;
  shortcutHint?: string;
  disabled?: boolean;
  onPress?: MouseEventHandler<HTMLButtonElement>;
  ref?: Ref<HTMLButtonElement>;
}

interface DateSample {
  full: string;
  short?: string;
  /** What a phone's narrow head measures instead: this year's months stand there without the year. */
  narrow?: string;
}

export interface CalendarHeadProps {
  /** The span on screen, or the place's name. */
  title: string;
  /** The same in fewer letters, for a head short of room. */
  shortTitle?: string;
  /** Representative date labels whose widest rendered form sizes the date slot. */
  titleSamples?: readonly DateSample[];
  /** On a phone every title of the view takes the height of its tallest sample. */
  titleSteady?: boolean;
  /** The date in a single-day title can stand as today’s badge. */
  todayNumber?: string;
  /** The span holds today, or something in the place waits: the title ends in the hot dot. */
  hot: boolean;
  /** A span of days is the way to a date: what the title's press does, said in full. */
  goTo?: Way & { open?: boolean };
  /** A second, smaller word after the title. */
  sub?: string;
  /** The week's number beside the date. With `onPress` it is the way to its week; without, it says where you are. */
  week?: {
    word: string;
    short: string;
    number: number;
    label: string;
    onPress?: MouseEventHandler<HTMLButtonElement>;
  };
  /** The span before and after. Left out in a place that is no span. */
  before?: Way;
  after?: Way;
  today?: Way & { keyHint?: string; alwaysOnPhone?: boolean; floating?: boolean };
  /** The view is not on today: on the phone Today then stands in the title line. */
  away?: boolean;
  /** The views: a view switch. */
  views?: ReactNode;
  search?: Way;
  /** The Agenda's control, and whether its panel stands. */
  agenda?: Way & { on: boolean };
  /** What waits for an answer: a doorbell. */
  bell?: ReactNode;
  more?: Way & { open?: boolean };
  /** The way between the two products, where the phone has it in its title line. */
  switcher?: ReactNode;
}

function tool(
  part: string,
  icon: IconName,
  way: Way | undefined,
  extra: { pressed?: boolean; opens?: "menu"; expanded?: boolean } = {},
) {
  if (!way) return null;
  return (
    <span className="oh-calhead-part" data-part={part}>
      <Button
        ref={way.ref}
        kind="quiet"
        icon={icon}
        label={way.label}
        title={way.title}
        shortcut={way.shortcut}
        shortcutHint={way.shortcutHint}
        disabled={way.disabled}
        onPress={way.onPress}
        {...extra}
      />
    </span>
  );
}

function weekWords(week: NonNullable<CalendarHeadProps["week"]>, number: number) {
  return (
    <>
      <span className="oh-calhead-wword">{week.word}</span>
      <span className="oh-calhead-wshort">{week.short}</span>
      {number}
    </>
  );
}

/** The week's number: with a press it is a button to its week; without, one named badge. */
function WeekBadge({ week }: { week: NonNullable<CalendarHeadProps["week"]> }) {
  if (week.onPress) {
    return (
      <button
        type="button"
        className="oh-control oh-calhead-week"
        data-way=""
        aria-label={week.label}
        data-tip={week.label}
        onClick={week.onPress}
      >
        {weekWords(week, week.number)}
      </button>
    );
  }
  // The role names the whole badge once the narrow rule hides the long word.
  return (
    <span className="oh-calhead-week" role="img" aria-label={week.label}>
      {weekWords(week, week.number)}
    </span>
  );
}

/** Where the title wraps, its last word takes the dot along. */
const JOINER = "\u2060";

function DateMeasure({
  samples,
  week,
  dot,
}: {
  samples: CalendarHeadProps["titleSamples"];
  week: CalendarHeadProps["week"];
  dot: ReactNode;
}) {
  return (
    <div className="oh-calhead-date-measure" aria-hidden="true">
      <div className="oh-display oh-calhead-title oh-calhead-samples">
        {samples?.map(({ full, short, narrow }) => (
          <span className="oh-calhead-sample" key={full}>
            {short ? (
              <>
                <span className="oh-calhead-full">{full}</span>
                <span className="oh-calhead-short">{short}</span>
              </>
            ) : narrow ? (
              <>
                <span className="oh-calhead-wide">{full}</span>
                <span className="oh-calhead-narrow">{narrow}</span>
              </>
            ) : (
              full
            )}
            {JOINER}
            {dot}
          </span>
        ))}
      </div>
      {week ? <span className="oh-calhead-week">{weekWords(week, 53)}</span> : null}
    </div>
  );
}

/**
 * One head for every view: the title, the two arrows, Today, the views, Search, the Agenda's
 * control, the bell, More. It sheds by its own width, in a fixed order, and the app decides nothing
 * about that. A key is a hint the app's own registry answers; the head only draws it.
 */
export function CalendarHead(p: CalendarHeadProps) {
  const measured = Boolean(p.goTo && p.titleSamples?.length);
  const dateWords = (written: string) => {
    const title = wordsBeforeDot(written);
    if (!p.todayNumber) return title;
    const start = title.indexOf(p.todayNumber);
    if (start < 0) return title;
    return (
      <>
        {title.slice(0, start)}
        <span className="oh-calhead-today-date" data-today-pulse-target="badge">
          {p.todayNumber}
        </span>
        {title.slice(start + p.todayNumber.length)}
      </>
    );
  };
  const abbreviated = p.shortTitle && p.shortTitle !== p.title;
  const words = abbreviated ? (
    <>
      <span className="oh-calhead-full">{dateWords(p.title)}</span>
      <span className="oh-calhead-short" aria-hidden>
        {dateWords(p.shortTitle!)}
      </span>
    </>
  ) : (
    dateWords(p.title)
  );
  // The narrow rule hides the long span, so the heading says its full name itself.
  const headingLabel = abbreviated ? [wordsBeforeDot(p.title), p.sub].filter(Boolean).join(" ") : undefined;
  const dot = <Dot kind={p.hot ? "hot" : "ink"} />;
  return (
    <header
      className="oh-calhead"
      data-away={p.away ? "" : undefined}
      data-week={p.week ? "" : undefined}
      data-floating-today={p.today?.floating ? "" : undefined}
      data-phone-navigation={p.today?.alwaysOnPhone ? "" : undefined}
    >
      {p.switcher}
      <div
        className="oh-calhead-date"
        data-measured={measured ? "" : undefined}
        data-steady={measured && p.titleSteady ? "" : undefined}
      >
        {measured ? <DateMeasure samples={p.titleSamples} week={p.week} dot={dot} /> : null}
        <div className="oh-calhead-date-content">
          <h1 className="oh-text oh-display oh-calhead-title" aria-label={headingLabel}>
            {p.goTo ? (
              <button
                ref={p.goTo.ref}
                type="button"
                className="oh-control oh-calhead-goto"
                aria-label={p.goTo.label}
                aria-haspopup="dialog"
                aria-expanded={p.goTo.open ?? false}
                data-shortcut-hint={p.goTo.shortcutHint}
                aria-current={p.todayNumber ? "date" : undefined}
                onClick={p.goTo.onPress}
                onKeyDown={preventRepeatedEnter}
              >
                {words}
                {JOINER}
                {dot}
              </button>
            ) : (
              <>
                {words}
                {dot}
              </>
            )}
            {p.sub ? <small className="oh-calhead-sub">{p.sub}</small> : null}
          </h1>
          {p.week ? <WeekBadge week={p.week} /> : null}
        </div>
      </div>
      <div className="oh-calhead-tools">
        {tool("before", "back", p.before)}
        {tool("after", "fwd", p.after)}
        {p.today ? (
          <span
            className="oh-calhead-part"
            data-part="today"
            data-always={p.today.alwaysOnPhone ? "" : undefined}
          >
            <Button
              kind={p.today.floating ? "ink" : "two"}
              size={p.today.floating ? undefined : "s"}
              icon={p.today.alwaysOnPhone && !p.today.floating ? "calendar" : undefined}
              label={p.today.alwaysOnPhone ? p.today.label : undefined}
              keyHint={p.today.keyHint}
              shortcut={p.today.shortcut}
              disabled={p.today.disabled}
              onPress={p.today.onPress}
            >
              {p.today.label}
            </Button>
          </span>
        ) : null}
        <span className="oh-calhead-gap" />
        {p.views}
        {tool("search", "search", p.search)}
        {tool("agenda", "agenda", p.agenda, { pressed: p.agenda?.on })}
        {p.bell}
        {tool("more", "more", p.more, { opens: "menu", expanded: p.more?.open })}
      </div>
    </header>
  );
}

import { HeldNotice } from "./HeldNotice.js";
import { useMailPatterns } from "./patterns.js";
import { useMemo } from "react";
import { DraftChipArrival } from "@ohmail/ui/calendar";
import { RefusalLine } from "@ohmail/ui/base";
import type { HeldEdge, RangeActs, RangeInput } from "@ohmail/app-logic/calendar";
import { useFrame } from "../frame/commands.js";
import type { Route } from "../frame/contract.js";
import { useMonthDraftRange } from "../month/MonthRunScope.js";
import type { MonthRun } from "../month/use-month-run.js";
import { useText } from "../text/index.js";
import { calendarSearchRoute } from "./CalendarKeys.js";
import { calendarSearchWords } from "./use-agenda-panel.js";
import type { Where } from "./where.js";
import type { CalendarViewProps } from "./view.js";
import { dayView } from "../day/index.js";
import { weekView } from "../week/index.js";
import { MonthView } from "../month/index.js";
import { YearView } from "../year/index.js";
import { AgendaView } from "../agenda/index.js";
import { SearchView } from "../calsearch/index.js";

export function CurrentView({
  where,
  monthRun,
  route,
  keysHere,
  timeProps,
  createDay,
  input,
  acts,
  edge,
}: {
  readonly where: Where;
  readonly monthRun: MonthRun | null;
  readonly route: Route;
  readonly keysHere: boolean;
  readonly createDay?: (day: string) => void;
  readonly timeProps: CalendarViewProps;
  readonly input: RangeInput;
  readonly acts: RangeActs;
  readonly edge: HeldEdge;
}) {
  const { place, agenda, span } = where;
  const { commands, host } = useFrame();
  const t = useText("calendar");
  const { phoneDay, setPhoneDay } = useMonthDraftRange();
  const drafting = route.words.panel === "new";
  const arrival = useMemo(() => (drafting ? { played: false } : null), [drafting]);
  const patterns = useMailPatterns();
  const view =
    place === "week" ? (
      <weekView.View {...timeProps} />
    ) : place === "day" ? (
      <dayView.View {...timeProps} />
    ) : place === "month" ? (
      <MonthView
        input={input}
        acts={
          setPhoneDay
            ? {
                ...acts,
                pick: (day) => {
                  setPhoneDay(day, day);
                  acts.pick(day);
                },
              }
            : acts
        }
        edge={edge}
        run={monthRun}
        onCloseDay={setPhoneDay ? () => setPhoneDay() : undefined}
        onSlot={timeProps.onSlot}
        createDay={timeProps.onSlot ? createDay : undefined}
        pickedDay={drafting && phoneDay ? (route.words.draftDay ?? phoneDay) : phoneDay}
        selection={timeProps.monthSelection}
        {...(timeProps.onDrag ? { onDrag: timeProps.onDrag } : {})}
      />
    ) : place === "year" ? (
      <YearView input={input} acts={acts} edge={edge} />
    ) : place === "agenda" ? (
      <AgendaView
        input={input}
        acts={acts}
        edge={edge}
        days={agenda.days}
        miniMonthDots={host.device.build.surface === "phone"}
        onMore={agenda.more}
        keysHere={keysHere && route.open === null}
      />
    ) : place === "calsearch" ? (
      <SearchView
        input={input}
        acts={acts}
        query={route.words.q ?? ""}
        onQuery={(q) =>
          commands.go(
            {
              ...calendarSearchRoute(route),
              words: calendarSearchWords(q, route.words.panel === "agenda"),
            },
            { replace: true },
          )
        }
        held={{ from: span.first, to: span.last }}
      />
    ) : (
      <RefusalLine>{t("notHere")}</RefusalLine>
    );
  return (
    <DraftChipArrival value={arrival}>
      {patterns && (place === "day" || place === "week") && (
        <HeldNotice
          edge={edge}
          first={span.first}
          last={span.last}
          today={where.today}
          className="cal-ag-note"
        />
      )}
      {view}
    </DraftChipArrival>
  );
}

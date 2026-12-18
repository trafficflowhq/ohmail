/**
 * THE CALENDAR'S REGISTRATION: the one record a shell hands the frame as `FrameSupplies.calendar`. Every slot is the
 * entry or `none`. The invitations, From mail, setup and the calendar's settings plug into their four lines below
 * (`places.frommail`, `places.calsettings`, `stage`, `panels.invitations`), and into nothing else of this folder.
 * The Agenda beside a view is drawn by the body itself, from the same occurrences as the view.
 */
import { NONE } from "../host/index.js";
import { CALENDAR_HOME } from "../frame/product.js";
import { useFrame } from "../frame/commands.js";
import type { ComponentType } from "react";
import type { PaneProps, CalendarEntry, CalendarPlaceId, PlaceEntry } from "../frame/contract.js";
import { lazyView } from "../frame/lazy-view.js";
import { useInvitations } from "../invitations/use-invitations.js";
import { CalendarRail } from "./CalendarRail.js";
import { calsettingsPlace } from "../calsettings/place.js";
import { fromMailPlaceWith } from "../frommail/registration.js";
import { CalendarAbove } from "./CalendarAbove.js";
import { useCalendarSwitchOffered } from "../calsettings/settings-read.js";
import { useCalendarFirstStep } from "./CalendarFirstStep.js";

const CalendarBody = lazyView(() => import("./CalendarBody.js").then((m) => ({ default: m.CalendarBody })));
const CalendarNoticeBody = lazyView(() =>
  import("./CalendarNoticeBody.js").then((m) => ({ default: m.CalendarNoticeBody })),
);
const InvitationsPanel = lazyView(() =>
  import("../invitations/InvitationsPanel.js").then((m) => ({ default: m.InvitationsPanel })),
);
const CalSetup = lazyView(() =>
  import("../calsetup/CalSetupStage.js").then((m) => ({ default: m.CalSetupStage })),
);
const FromMailList = lazyView(() =>
  import("../frommail/FromMailList.js").then((m) => ({ default: m.FromMailList })),
);
const FromMailReading = lazyView(() =>
  import("../frommail/FromMailReading.js").then((m) => ({ default: m.FromMailReading })),
);
/** The six views are places of one mounted body: the hours in view and the open event stay across a change of view. */
export function views(Wide: ComponentType<PaneProps>) {
  const view = (id: CalendarPlaceId): PlaceEntry => ({
    id,
    body: "calendar",
    rail: null,
    panes: { kind: "wide", Wide },
  });

  return {
    week: view("week"),
    day: view("day"),
    month: view("month"),
    year: view("year"),
    agenda: view("agenda"),
    calsearch: view("calsearch"),
  };
}

function useCalendarWants(): boolean {
  const { host } = useFrame();
  return Boolean(useInvitations(host.wires.calendar)?.groups.waiting);
}

function useCalendarSwitchHome(): CalendarPlaceId | undefined {
  return useCalendarFirstStep() ? CALENDAR_HOME : undefined;
}

export const calendar: CalendarEntry = {
  preload: () => void CalendarBody.preload().catch(() => {}),
  places: {
    ...views(CalendarBody),
    frommail: fromMailPlaceWith(FromMailList, FromMailReading),
    calsettings: calsettingsPlace,
  },
  stage: { id: "calSetup", Body: CalSetup },
  panels: { agenda: NONE, invitations: InvitationsPanel },
  Rail: CalendarRail,
  Above: CalendarAbove,
  useSwitchOffered: useCalendarSwitchOffered,
  useSwitchHome: useCalendarSwitchHome,
  useWants: useCalendarWants,
};

export const calendarNoticePlace: PlaceEntry = {
  id: "week",
  body: "calendar",
  rail: null,
  panes: { kind: "wide", Wide: CalendarNoticeBody },
};

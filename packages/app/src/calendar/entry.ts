/** In the calendar app the first list is the calendar itself. */
import { calendar as registration, views } from "./mail.js";
import { CalendarBody } from "./CalendarBody.js";

import { calSetupStage } from "../calsetup/index.js";
import { fromMailPlace } from "../frommail/place.js";
import { InvitationsPanel } from "../invitations/InvitationsPanel.js";
import type { CalendarEntry } from "../frame/contract.js";

export const calendar: CalendarEntry = {
  ...registration,
  places: {
    ...registration.places,
    ...views(CalendarBody),
    frommail: fromMailPlace,
  },
  stage: calSetupStage,
  panels: { ...registration.panels, invitations: InvitationsPanel },
};

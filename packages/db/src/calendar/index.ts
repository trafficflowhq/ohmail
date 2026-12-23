/**
 * `@trafficflow/db/calendar` — the calendar's part of the database package, behind an entry of its
 * own. The root barrel never re-exports it: the phone's engine is built from that barrel, and it
 * may hold no calendar code and name no calendar table (its bundle census refuses both). The
 * tables themselves are declared with the mail schema (`schema-mail.ts`, mail 0205).
 */
export {
  CALENDAR_PROVIDERS, CALENDAR_CONNECTION_STATUSES, CALENDAR_SYNC_FAULTS, CALENDAR_TIME_KINDS,
  CALENDAR_CLOSED_SETS,
  isCalendarProvider, isCalendarConnectionStatus, isCalendarSyncFault, isCalendarTimeKind, asCalendarSyncFault,
} from "./closed-sets.js";
export {
  CALENDAR_TABLES, CALENDAR_DELETE_ORDER, type CalendarTableName, type CalendarTableRow,
} from "./classes.js";
export {
  CALENDAR_UID_MAX_BYTES, CALENDAR_OCCURRENCE_KEY_MAX_BYTES, CALENDAR_ADDRESS_MAX_BYTES, CALENDAR_PROVIDER_ID_MAX_BYTES,
  fitsCalendarBytes,
} from "./bounds.js";
export {
  sweepCalendarConnectionStep, sweepMailboxCalendarStep, CALENDAR_ERASE_BATCH, type CalendarErasureStep,
} from "./erasure.js";
export {
  holdCalendarConnection, holdCalendarMailbox, fencedConnectionWrite, CalendarConnectionGone, type CalendarConnectionLock, type HeldCalendarConnection,
} from "./fence.js";
export {
  CAL_WRITE_OPS, CAL_WRITE_STATES, CALENDAR_WRITE_FAULTS, isCalWriteOp, isCalWriteState, isCalendarWriteFault, asCalendarWriteFault,
  type CalWriteOp, type CalWriteState,
} from "./writes.js";
export {
  CALENDAR_DEFAULT_ALARM, CALENDAR_WRITE_LIMITS, CALENDAR_WRITE_PAYLOAD_VERSION, CONTINUED_FIELDS, appliedPayloadOf, calendarActFingerprint, changedDaysOf, endedDayOf, exceptionBaseOf, isOccurrenceKey, isSeriesRow, isWriteKey,
  isWriteUuid, parseCalendarAct, parseWritePayload, isAttendeeCopy, sharedCalDavCalendar, sharedCopyNeedsProtection, verifiedOrganizer, writeActRefusal, writePayloadOf, writeRowOf,
  type CalendarTransfer, type CalendarTransferProgress, type CalendarWriteActRefusal, type CalendarWriteContinuation, type CalendarWriteException, type CalendarWritePayload, type CalendarWriteRow, type CalendarWriteRowFacts,
  type ContinuedField,
} from "./write-act.js";
export { calendarOriginalOf, connectedAttendee, oauthIdentityAmbiguous, organizerPrincipalAddress, ownOrganizerAddresses, publishCalendarOrganizerChanges } from "./own-organizers.js";
export { changedSeriesAudience, type SeriesCancellation } from "./series-audience.js";
export { FILE_ZONES_REVISION, zonesRead } from "./zones-read.js";
export { limitCalendarRefusals } from "./refusal-history.js";

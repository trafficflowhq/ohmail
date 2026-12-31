import type { CalendarEventAct, CalendarWriteReceipt, Assert, CalendarReason, CalendarWriteFault, Complete } from "@ohmail/wire";

const CALENDAR_REASONS = [
  "calendar_off", "calendar_read_only", "calendar_writes_full", "calendar_write_left",
  "calendar_connection_stopped",
] as const satisfies readonly CalendarReason[];
type _RouteWords = Assert<Complete<CalendarReason, typeof CALENDAR_REASONS>>;

const ROUTE_WORDS = [
  ...CALENDAR_REASONS, "validation_failed", "not_found", "payload_too_large",
  "idempotency_replay", "unknown",
] as const;
export type CalendarRefusalWord = (typeof ROUTE_WORDS)[number];

const WRITE_WORDS = [
  "sign_in_refused", "sign_in_incomplete", "consent_needed", "forbidden", "not_found",
  "no_service", "not_a_calendar", "ended", "token_gone", "throttled", "unavailable",
  "address_invalid", "address_not_allowed", "port_not_allowed", "host_unresolved", "host_changed",
  "too_many_redirects", "redirect_invalid", "page_link_refused", "timeout", "connection_failed",
  "too_large", "unreadable", "unsupported", "provider_off", "unknown", "version_stale",
  "version_unknown", "event_gone", "read_only", "left_out", "invitees_unsupported",
  "repeat_unsupported", "field_unwritable", "earlier_refused", "content_refused", "expired", "answer_unconfirmed", "answer_changed", "answer_not_kept", "answer_unverified", "answer_scope_missing", "move_copy_left", "move_unresolved", "move_destination_unavailable", "not_available_yet",
] as const satisfies readonly CalendarWriteFault[];
type _WriteWords = Assert<Complete<CalendarWriteFault, typeof WRITE_WORDS>>;

function wordOf<T extends string>(words: readonly T[], value: unknown): T | "unknown" {
  return words.find((word) => word === value) ?? "unknown";
}

export const refusalWordOf = (value: unknown) => wordOf(ROUTE_WORDS, value);
export const writeFaultOf = (value: unknown) => wordOf(WRITE_WORDS, value);

export type CalendarResult =
  | { readonly kind: "taken"; readonly write?: CalendarWriteReceipt }
  | { readonly kind: "refused"; readonly write?: CalendarWriteReceipt; readonly answer?: Extract<CalendarEventAct, {kind: "calendar_event_answer"}>; readonly word: CalendarRefusalWord | CalendarWriteFault };

/** One terminal result, indexed by the pending write's original key in the account mirror. */
export interface CalendarSettlement {
  readonly expiresAt: number;
  readonly reference: { readonly type: "event" | "write"; readonly id: string };
  readonly result: CalendarResult;
  /**
   * Set for a write our server recorded whose mark its answer did not lay into this device's mirror: until this
   * instant the device may say the change waits at our server on the receipt alone. From the read-back on, the
   * record speaks: its mark while the write is owed, nothing once the mark has left it.
   */
  readonly waitUntil?: number;
  /**
   * Set with `waitUntil`: the mirror's number of the copy it held of the record when the receipt was made (the
   * answer's own copy included, 0 where it held none). A copy with a later number is the read-back, with the
   * write's mark or without: from then on the receipt says nothing, whatever `waitUntil` still allows.
   */
  readonly seenSeq?: number;
  /**
   * The act of a new event our server refused without recording a write. Nothing holds the event then: our server
   * took no copy, so this receipt is all the device has of what the person wrote.
   */
  readonly made?: Extract<CalendarEventAct, { kind: "calendar_event_create" }>;
}

export function calendarSettlementExpiry(entity: unknown): number {
  const expiresAt = (entity as Partial<CalendarSettlement> | null)?.expiresAt;
  return typeof expiresAt === "number" && Number.isFinite(expiresAt) ? expiresAt : 0;
}

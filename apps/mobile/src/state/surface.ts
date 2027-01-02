/**
 * The unknown≠empty reading this app renders every list through. It LIVES in
 * `@ohmail/client-engine` now: the web enforced the same rule by hand per view and its Ohbox
 * missed, so the rule moved to the package both surfaces compile rather than being copied into
 * a second one. This file stays as the phone's spelling of the import — every screen here says
 * `from "./surface"` — and adds nothing to it.
 */

export { decidePress, readCalendarSnapshot, type CalendarSnapshot } from "@ohmail/client-engine";
export { countWhen, isPendingOutboxSend, listSurface, metaWhen, MUTATION_KINDS, saysEmpty } from "@ohmail/client-engine";
export type { ListSurface, ListSurfaceInput } from "@ohmail/client-engine";
// Is a first import still unknown: the web strip's bounded floor, which the Screener's empty shelf reads.
export { importFloorInWindow } from "@ohmail/client-engine";

// The native bridge uses the same notice text limits as the other surfaces.
export { cleanNoticeText, cleanWidgetLine, type MailNoticeDetails } from "@ohmail/client-engine";

export {
  arrivalMs, consentPartition, feedPartition, isOwnSent, ohboxRows, presentationReader, screenerSegments, triagePiles,
} from "@ohmail/client-engine";
export type { EntityReader } from "@ohmail/client-engine";
export type { EngineMessage } from "@ohmail/wire";

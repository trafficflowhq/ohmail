/** WHAT A MOVE SAYS WHEN IT IS ANSWERED: how many rows went where, what did not go, and whose later mail follows. */
import type { OhmailView } from "@ohmail/wire";
import { tallyVerdicts, type PressVerdict } from "@ohmail/client-engine";
import { PLACE_LABEL } from "../text/format.js";
import { organizerRefusalOf } from "./organizer-refusal.js";
import type { MoveContext } from "./verb-context.js";

export type ReportContext = Pick<MoveContext, "engine" | "press" | "t" | "toast">;
export type Confirmation = (count: number) => string;

function refusalForMove(cx: ReportContext, verdict: Extract<PressVerdict, { kind: "refused" }>): string {
  const { refusal } = verdict;
  const organizer = organizerRefusalOf(refusal);
  if (organizer) {
    const copy = cx.press.refusalCopy;
    if (organizer.kind === "nobody" || organizer.kind === "starting") return copy.nobody();
    return organizer.name ? copy.named(organizer.name) : copy.unknown();
  }
  if (refusal?.status === 404) return cx.t("ohbox.toastMoveGone");
  return cx.t(refusal?.status ? "ohbox.toastMoveDenied" : "ohbox.toastMoveFailed");
}

/** A move that also decides later mail says so at the press, whatever way it was made. */
function futureLine(cx: ReportContext, senders: readonly string[]): string | undefined {
  if (senders.length === 0) return undefined;
  return cx.t("ohbox.toastMoveFuture", { count: senders.length, sender: senders[0]! });
}

export function reportFiling(
  cx: ReportContext,
  view: OhmailView,
  outcomes: readonly PressVerdict[],
  changesRouting: boolean,
  confirmed?: Confirmation,
  ruled: readonly string[] = [],
  rows?: number,
): { sentence: string; line?: string } {
  const { applied, queued, refused, holder } = tallyVerdicts(outcomes);
  const organizer = outcomes.filter((out) => out.kind === "queued" && out.wait === "organizer").length;
  const retrying = queued - organizer;
  const place = PLACE_LABEL[view] ?? view;
  if (confirmed) {
    if (applied === outcomes.length) {
      const line = applied > 0 ? futureLine(cx, ruled) : undefined;
      return line === undefined
        ? { sentence: confirmed(applied) }
        : { sentence: cx.t("ohbox.toastBulkMovedSenders", { count: rows ?? applied, place }), line };
    }
    const first = outcomes[0];
    if (outcomes.length === 1 && first?.kind === "refused") {
      return {
        sentence: refusalForMove(cx, first),
        ...(changesRouting ? { line: cx.t("ohbox.toastMoveRoutingStays", { place }) } : {}),
      };
    }
  }
  /* Nothing moved, while the senders' routing still changes: a short verdict, and the routing on a line of its own
     that wraps beside Undo rather than being cut off in the pill. */
  if (applied === 0 && queued === 0 && outcomes.length > 0) {
    return changesRouting
      ? {
          sentence: cx.t("ohbox.toastBulkMoveFailedWithRouting"),
          line: cx.t("ohbox.toastBulkMoveRoutingStays", { place }),
        }
      : { sentence: cx.t("ohbox.toastBulkMoveFailed") };
  }

  const details = [
    refused > 0 ? cx.t("ohbox.pressPartlyRefused", { count: refused }) : "",
    organizer > 0 ? cx.t("ohbox.pressPartlyQueued", { count: organizer }) : "",
    retrying > 0 ? cx.t("ohbox.pressPartlyRetrying", { count: retrying }) : "",
  ]
    .filter(Boolean)
    .join(" ");
  const filed =
    applied > 0 || outcomes.length === 0
      ? cx.t("ohbox.toastBulkMovedSenders", { count: details ? applied : (rows ?? applied), place })
      : null;
  if (filed === null && organizer === queued && refused === 0)
    return { sentence: cx.press.queuedSentence(holder) };
  if (filed === null) return { sentence: details };
  const line = applied > 0 ? futureLine(cx, ruled) : undefined;
  return { sentence: details ? `${filed}. ${details}` : filed, ...(line === undefined ? {} : { line }) };
}

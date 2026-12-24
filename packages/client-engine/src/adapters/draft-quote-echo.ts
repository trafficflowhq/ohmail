import { hasEditedQuotedHistory } from "@trafficflow/core/outbound-text";
import { MutationRejectedError } from "../types.js";

/** What a person edited in a quote and the server did not keep: said, so the words stay in this editor. */
function refused(row: string): MutationRejectedError {
  return new MutationRejectedError(
    "The server did not save the edited quoted history.",
    { code: "draft_unsaved", retryable: false, entityId: row },
  );
}

/**
 * THE SERVER KEPT THE EDITED QUOTE, or the save is refused here. Most saves hold none, and most answers repeat it
 * word for word: both are settled at once, with nothing to wait for. Only a quote that came back in another spelling
 * is parsed, by the parser no start of the app loads (`canonical-quote.ts`).
 */
export function requireDraftQuoteEcho(written: unknown, echoed: unknown, row: string): Promise<void> | undefined {
  if (typeof written !== "string" || !hasEditedQuotedHistory(written)) return undefined;
  if (typeof echoed !== "string" || !hasEditedQuotedHistory(echoed)) throw refused(row);
  if (written === echoed) return undefined;
  // A parser that does not load leaves the quote unconfirmed, and that is said with the row the server made.
  return import("./canonical-quote.js").then(({ canonicalQuote: of }) => of(written) === of(echoed), () => false)
    .then((kept) => {
      if (!kept) throw refused(row);
    });
}

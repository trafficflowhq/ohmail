/**
 * A ROW'S CONVERSATION AS SQUARES: one a letter, read, unread or the account's own, in a run around the newest where
 * the row's room is short. History's rows and Search's draw a conversation so, as the Ohbox's rows do.
 */
import { ReadSquares, type SquareKind } from "@ohmail/ui/mail";
import type { ThreadMark } from "@ohmail/client-engine";
import { useSquaresRun } from "../ohbox/squares-run.js";
import { useText } from "../text/index.js";

const SQUARE: Record<ThreadMark, SquareKind> = { read: "seen", unread: "unseen", mine: "own" };

export function ConversationSquares({ marks }: { readonly marks: readonly ThreadMark[] }) {
  const t = useText("ohbox");
  const run = useSquaresRun(marks.length, -1);
  if (run === null) return null;
  return (
    <ReadSquares
      axis="row"
      squares={marks.map((mark) => SQUARE[mark])}
      run={run}
      label={t("row.marks", {
        count: marks.length,
        unread: marks.filter((mark) => mark === "unread").length,
      })}
    />
  );
}

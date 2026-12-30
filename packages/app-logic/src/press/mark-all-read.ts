/**
 * MARK ALL READ, one press for every list that offers it: said at once with its Undo, and said again with the true
 * number where the server refused a part. It is one act for `z`, whichever of the two sentences stands.
 */
import type { EngineMutation } from "@ohmail/wire";
import {
  chunkMarkSeen,
  inverseMutations,
  placesOf,
  readBack,
  type EntityReader,
  type OhmailEngine,
} from "@ohmail/client-engine";
import { markAllReads } from "../reading/read-all.js";
import type { Translator } from "../text/translator.js";
import type { ShellDispatch } from "./shell-dispatch.js";

/**
 * `line`: in a stream, what puts its line back as it stood, last, so the letters are new again and not only unread.
 * Asked when it is needed: `null` once the line stands elsewhere than this press put it.
 */
export type MarkAllReadPress = (
  ids: readonly string[],
  said: string,
  line?: () => EngineMutation | null,
) => void;

/**
 * An Undo offered at the press and taken once the press has its answer (`ready`: whether any of it stands). Answers
 * the door that says it again in other words, on the same act.
 */
export type OfferAtPress = (
  sentence: string,
  back: () => EngineMutation[],
  ready: Promise<boolean>,
) => ((sentence: string) => boolean) | undefined;

/**
 * A read's way back over letters a list says are unread. A long list shows letters this device holds no row of any more:
 * the press turns them as well, so they come back as well.
 */
function unreadAgain(
  before: EntityReader,
  read: Extract<EngineMutation, { kind: "mark_seen" }>,
): EngineMutation[] {
  const unheld = read.messageIds.filter((id) => before.get("message", id) == null);
  const back = inverseMutations(before, read);
  return unheld.length === 0 ? back : [{ kind: "mark_seen", messageIds: unheld, unread: true }, ...back];
}

export function markAllReadPress({
  engine,
  t,
  toast,
  dispatchPress,
  refusalSentence,
  offerAtPress,
}: Pick<ShellDispatch, "dispatchPress" | "refusalSentence"> & {
  engine: Pick<OhmailEngine, "verbRead" | "messageIsGone">;
  t: Translator;
  toast: (sentence: string) => void;
  offerAtPress: OfferAtPress;
}): MarkAllReadPress {
  return (ids, said, line) => {
    const reads = markAllReads(ids);
    /* Read off the mirror before the press, as every read's way back is: exactly the letters this press turns. */
    const before = engine.verbRead();
    const back = reads.map((read) => chunkMarkSeen(unreadAgain(before, read)));
    const places = placesOf(before, ids);
    const answers = Promise.all(reads.map((read) => dispatchPress(read)));
    let stood: readonly boolean[] = [];
    const undo = (): EngineMutation[] => {
      const taken = back.filter((_, i) => stood[i]).flat();
      const gone = (id: string) => engine.messageIsGone(id);
      const lineBack = line?.() ?? null;
      return [...readBack(places, engine.verbRead(), taken, gone), ...(lineBack === null ? [] : [lineBack])];
    };
    const ready = answers.then((verdicts) => {
      stood = verdicts.map((v) => v.kind !== "refused");
      return stood.includes(true);
    });
    const again = offerAtPress(said, undo, ready);
    if (!again) toast(said);
    void answers.then((verdicts) => {
      const refusals = verdicts.flatMap((v) => (v.kind === "refused" ? [v.refusal] : []));
      if (refusals.length === 0) return;
      const done = reads.reduce((n, read, i) => (stood[i] ? n + read.messageIds.length : n), 0);
      const partly = t("ohbox.toastBulkReadPartial", { done, count: ids.length });
      if (done === 0) {
        // Every letter is as new as it was, so the stream's line stands where it stood.
        const lineBack = line?.() ?? null;
        if (lineBack !== null) void dispatchPress(lineBack);
        toast(refusalSentence(refusals[0]));
      } else if (!again?.(partly)) toast(partly);
    });
  };
}

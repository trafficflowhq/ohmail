/**
 * THE SEARCH OF THE SCREENER'S SECTIONS: one field in the head for all of them, as every list has it. It narrows the
 * senders waiting, screened out or in Spam by name, address and the subjects they sent. The mail server's own Junk has
 * the same field in the same place, and asks that folder.
 */
import { useMemo, useRef } from "react";
import { acceptDestOf, type ScreenerState } from "@ohmail/app-logic/screener";
import { FindField } from "@ohmail/ui/base";
import { useText } from "../../text/index.js";
import { foldWords, quickTerms, useQuickState, useQuickStore } from "@ohmail/app-logic/lists/quick-find";
import { displayAddress } from "@ohmail/app-logic/text/idn";
import { NONE } from "../../host/index.js";
import { useQuickReach } from "../../place-list/QuickFind.js";
import { useScreener, useScreenerBeside, type ScreenerSegment } from "../contract.js";

export function JunkFind({
  value,
  phone,
  onChange,
}: {
  value: string;
  phone: boolean;
  onChange: (value: string) => void;
}) {
  const t = useText("screener");
  const clear = useText("quickFind")("clear");
  const box = useRef<HTMLInputElement>(null);
  useQuickReach("screener", box);
  return (
    <div className="pl-quick">
      <FindField
        ref={box}
        keyShortcuts="/"
        size={phone ? undefined : "m"}
        label={t("junkSearchLabel")}
        placeholder={t("junkSearchPlaceholder")}
        value={value}
        onChange={onChange}
        enterKeyHint="search"
        clear={{ label: clear, onPress: () => onChange("") }}
      />
    </div>
  );
}

export interface ScreenedSearch {
  /** The Screener's state as it is. */
  readonly all: ScreenerState;
  readonly filtering: boolean;
  readonly matched: number;
  /** The section's matching rows and the counts for actions on them. */
  readonly model: ScreenerState;
  /** The other sections the words are found in, and how often. */
  readonly beside: readonly { segment: ScreenerSegment; count: number }[];
}

const SEGMENTS: readonly ScreenerSegment[] = ["waiting", "screened", "spam"];

/** The section's rows under the words of the Screener's field. */
export function useScreenedSearch(segment: ScreenerSegment): ScreenedSearch {
  const model = useScreener();
  /* The mail server's own Junk has a field of its own: words typed in another section never narrow it unseen. */
  const ownJunk = useScreenerBeside().junk !== NONE;
  const ownField = ownJunk && segment === "spam";
  const { shown } = useQuickStore();
  const { words, widened } = useQuickState("screener");
  const { found, beside } = useMemo(() => {
    const terms = ownField ? [] : quickTerms(words);
    if (!terms.length) return { found: model, beside: [] };
    const includesTerms = (fields: (string | null | undefined)[]) => {
      const text = foldWords(fields.join("\n"));
      return terms.every((term) => text.includes(term));
    };
    /* The card shows a decoded domain, so the words may name it: the readable address joins the raw one. */
    const matches = ({ from, held }: ScreenerState["waiting"][number]) =>
      includesTerms([
        from.name,
        from.address,
        displayAddress(from.address),
        ...held.map((letter) => letter.subject),
      ]);
    const waiting = model.waiting.filter(matches);
    const undecided = waiting.filter((sender) => !model.isExiting(sender.id));
    const screenedOut = model.screenedOut.filter(matches);
    const spam = model.spam.filter((row) => matches(row.sender));
    const decided = model.decided.filter(({ sender }) => matches(sender));
    const failedAtGate = model.failedAtGate?.filter(({ from, subject }) =>
      includesTerms([from.name, from.address, displayAddress(from.address), subject]),
    );
    /* The waiting section's matches are its senders AND its pending decisions and failed checks. */
    const counts = {
      waiting: undecided.length + decided.length + (failedAtGate?.length ?? 0),
      screened: screenedOut.length,
      spam: spam.length,
    };
    /* With the server's Junk the Spam section keeps its own field and does not narrow to these words: no
       count, and no link, to a list that would not show the match. */
    const beside = SEGMENTS.filter(
      (other) => other !== segment && !(ownJunk && other === "spam") && counts[other] > 0,
    ).map((other) => ({
      segment: other,
      count: counts[other],
    }));
    if (segment === "screened") return { found: { ...model, screenedOut }, beside };
    if (segment === "spam") return { found: { ...model, spam }, beside };
    const found = {
      ...model,
      waiting,
      waitingCount: undecided.length,
      spamAllCount: undecided.length,
      suggestedCount: undecided.filter((row) => acceptDestOf(row) !== null).length,
      decided,
      failedAtGate,
    };
    return { found, beside };
  }, [model, words, segment, ownJunk, ownField]);
  /* The letters the section already draws stand out of the rest of the mail once the words are widened. */
  const held = useMemo(() => {
    if (segment !== "waiting" || !widened) return null;
    const ids = new Set<string>();
    for (const row of found.waiting) for (const letter of row.held) ids.add(letter.id);
    for (const { sender } of found.decided) for (const letter of sender.held) ids.add(letter.id);
    for (const row of found.failedAtGate ?? []) ids.add(row.id);
    return ids;
  }, [segment, widened, found]);
  if (held !== null) shown.set("screener", held);
  const matched =
    segment === "screened"
      ? found.screenedOut.length
      : segment === "spam"
        ? found.spam.length
        : found.waiting.length + found.decided.length + (found.failedAtGate?.length ?? 0);
  return { all: model, filtering: found !== model, matched, model: found, beside };
}

/**
 * THE SEARCH OF A SCREENER SECTION: the kit's search for a list, over the section's rows at their edges, named for a
 * screen reader and drawn with no label of its own. Junk searches its letters with it, and Screened out its senders
 * (their names, addresses and held letters' subjects), here.
 */
import { useMemo, useState, type ReactNode } from "react";
import { senderMatches } from "@ohmail/app-logic/press/quarantine-shelf";
import { hasRealSuggestion, type ScreenerState } from "@ohmail/app-logic/screener";
import { Field } from "@ohmail/ui/base";
import { ListLine } from "@ohmail/ui/mail";
import { useText } from "../../text/index.js";
import { foldWords, quickTerms, useQuickState } from "@ohmail/app-logic/lists/quick-find";
import { useScreener, type ScreenerSegment } from "../contract.js";

export function Find({
  label,
  placeholder,
  value,
  onChange,
}: {
  label: string;
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <div className="sc-find">
      <Field
        type="search"
        bare
        sign="search"
        label={label}
        placeholder={placeholder}
        value={value}
        onChange={onChange}
      />
    </div>
  );
}

export interface ScreenedSearch {
  /** The Screener's state as it is. */
  readonly all: ScreenerState;
  readonly filtering: boolean;
  readonly matched: number;
  readonly query: string;
  readonly setQuery: (query: string) => void;
  /** The section's matching rows and the counts for actions on them. */
  readonly model: ScreenerState;
  /** The section holds senders: its search stands. */
  readonly offered: boolean;
  /** Words were typed and found nobody. */
  readonly missed: boolean;
}

/** The section's search: Screened out by its own field, the senders waiting by the Screener's field in the head. */
export function useScreenedSearch(segment: ScreenerSegment): ScreenedSearch {
  const on = segment === "screened";
  const waitingOn = segment === "waiting";
  const model = useScreener();
  const [query, setQuery] = useState("");
  const term = on ? query.trim() : "";
  const senders = model.screenedOut;
  /* The Screener's own field narrows the senders waiting: by name, address and the subjects they sent. */
  const quickWords = useQuickState("screener").words;
  const asked = waitingOn ? quickWords : "";
  const found = useMemo(() => {
    if (term) return { ...model, screenedOut: senders.filter((sender) => senderMatches(sender, term)) };
    const terms = quickTerms(asked);
    if (!terms.length) return model;
    const includesTerms = (fields: (string | null | undefined)[]) => {
      const words = foldWords(fields.join("\n"));
      return terms.every((term) => words.includes(term));
    };
    const matches = ({ from, held }: ScreenerState["waiting"][number]) =>
      includesTerms([from.name, from.address, ...held.map((letter) => letter.subject)]);
    const waiting = model.waiting.filter(matches);
    const undecided = waiting.filter((sender) => !model.isExiting(sender.id));
    return {
      ...model,
      waiting,
      waitingCount: undecided.length,
      spamAllCount: undecided.length,
      suggestedCount: undecided.filter(hasRealSuggestion).length,
      decided: model.decided.filter(({ sender }) => matches(sender)),
      failedAtGate: model.failedAtGate?.filter(({ from, subject }) =>
        includesTerms([from.name, from.address, subject]),
      ),
    };
  }, [model, senders, term, asked]);
  return {
    all: model,
    filtering: found !== model,
    matched: found.waiting.length + found.decided.length + (found.failedAtGate?.length ?? 0),
    query,
    setQuery,
    model: found,
    offered: on && (senders.length > 0 || query !== ""),
    missed: term.length > 0 && found.screenedOut.length === 0,
  };
}

export function ScreenedFind({ search }: { search: ScreenedSearch }) {
  const t = useText("screener");
  return search.offered ? (
    <Find
      label={t("screenedSearchLabel")}
      placeholder={t("screenedSearchPlaceholder")}
      value={search.query}
      onChange={search.setQuery}
    />
  ) : null;
}

/** What the section says under its rows: that the words found nobody, or else its own empty state. */
export function ScreenedNone({ search, empty }: { search: ScreenedSearch; empty: ReactNode }) {
  const t = useText("screener");
  return search.missed ? <ListLine>{t("screenedSearchNone", { q: search.query.trim() })}</ListLine> : empty;
}

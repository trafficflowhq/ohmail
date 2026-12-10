/**
 * THE SEARCH OF A SCREENER SECTION: the kit's search for a list, over the section's rows at their edges, named for a
 * screen reader and drawn with no label of its own. Junk searches its letters with it, and Screened out its senders
 * (their names, addresses and held letters' subjects), here.
 */
import { useMemo, useState, type ReactNode } from "react";
import { senderMatches } from "@ohmail/app-logic/press/quarantine-shelf";
import type { ScreenerState } from "@ohmail/app-logic/screener";
import { Field } from "@ohmail/ui/base";
import { ListLine } from "@ohmail/ui/mail";
import { useText } from "../../text/index.js";
import { quickTerms, useQuickState } from "@ohmail/app-logic/lists/quick-find";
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
  readonly query: string;
  readonly setQuery: (query: string) => void;
  /** The Screener's state with Screened out cut down to the senders the words find. */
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
  const waiting = model.waiting;
  const narrowed = useMemo(() => {
    const quick = quickTerms(asked);
    return quick.length === 0
      ? waiting
      : waiting.filter((sender) => quick.every((word) => senderMatches(sender, word)));
  }, [waiting, asked]);
  const found = useMemo(() => {
    const kept = narrowed === waiting ? model : { ...model, waiting: narrowed };
    return term.length > 0
      ? { ...kept, screenedOut: senders.filter((sender) => senderMatches(sender, term)) }
      : kept;
  }, [model, senders, term, narrowed, waiting]);
  return {
    all: model,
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

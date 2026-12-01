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
import { useScreener } from "../contract.js";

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

export function useScreenedSearch(on: boolean): ScreenedSearch {
  const model = useScreener();
  const [query, setQuery] = useState("");
  const term = on ? query.trim() : "";
  const senders = model.screenedOut;
  const found = useMemo(
    () =>
      term.length > 0
        ? { ...model, screenedOut: senders.filter((sender) => senderMatches(sender, term)) }
        : model,
    [model, senders, term],
  );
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

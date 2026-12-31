/** What Search has answered so far, including the confirmed scope, count and wait. */
import type { SearchListModel, SearchVerdict } from "@ohmail/app-logic/search";
import type { Text } from "../text/index.js";

/** One line under the results. */
export interface SaidLine {
  readonly say: string;
  /** Something is still being read: a status that is busy. */
  readonly busy?: boolean;
  /** A settled scope whose change should be announced. */
  readonly said?: boolean;
  /** A refusal or a part that could not be reached. */
  readonly warn?: boolean;
  /** Its one press: ask the whole mailbox again. */
  readonly again?: boolean;
  /** The wait that follows that press: the same line, so focus keeps its place. */
  readonly searching?: true;
  /** Its one press: continue walking past the relevance bound. */
  readonly further?: boolean;
}

export interface Said {
  /** The count beside Results, as it is printed. */
  readonly count?: string;
  readonly lines: readonly SaidLine[];
}

function verdictLines(model: SearchListModel, t: Text, total: string): SaidLine[] {
  const v = model.verdict;
  const reading: SaidLine[] = model.indexing ? [{ say: t("saidReading"), busy: true }] : [];
  switch (v.kind) {
    case "none":
      return [];
    case "device":
    case "unfinished":
    case "noStore":
      return reading;
    case "searching":
      return [...reading, { say: t("saidSearching"), busy: true, searching: true }];
    case "unanswered": {
      /* With no hits, the silent server has no answer to attribute: the device sentence may only name hits that stand. */
      const key =
        model.found === 0
          ? v.refused
            ? "scopeFailedAlone"
            : "scopeUnansweredAlone"
          : v.refused
            ? "scopeFailed"
            : "scopeUnanswered";
      return [...reading, { say: t(key), warn: true, again: true }];
    }
    case "matched": {
      if (v.scope === "synced") return [...reading, { say: t("saidSynced"), said: true }];
      if (v.scope === "mirror") return [...reading, { say: t("saidMirror"), warn: true, again: true }];
      if (v.near || v.count.kind === "exact") return reading;
      return [...reading, { say: t(v.count.kind === "about" ? "saidAbout" : "saidAtLeast", { total }) }];
    }
    default:
      return v satisfies never;
  }
}

export function saidOf(model: SearchListModel, t: Text, locale: string): Said {
  const v = model.verdict;
  const total = new Intl.NumberFormat(locale).format(v.kind === "matched" ? v.count.n : model.found);
  const lines = verdictLines(model, t, total);
  if (model.storeIndexing !== null)
    lines.push({ say: t("saidIndexing", { percent: model.storeIndexing }), busy: true });
  if (model.bounded !== null) {
    // A finished walk over ranked rows is told its rank; a paused walk, and every other case, can still go further.
    const ranked = (model.sort ?? "relevance") === "relevance";
    if (ranked && !model.walkPaused && v.kind !== "unfinished" && model.found > 0 && !model.cutShort) {
      // Under facets, found is the count left; unfiltered, found may be the archive total.
      const left = model.filtered ? model.found : model.bounded;
      lines.push({ say: t("saidBounded", { count: left.toLocaleString(locale) }) });
    } else {
      let key: "saidCutShort" | "saidMorePages" | "saidBoundedEmpty" | "saidOlderMatches";
      if (model.cutShort) key = "saidCutShort";
      else if (!ranked) key = "saidMorePages";
      else if (model.found === 0) key = "saidBoundedEmpty";
      else key = "saidOlderMatches";
      lines.push({ say: t(key), further: true });
    }
  }
  // While the whole mailbox is still asked, what this device found is a beginning, not the count.
  const more = v.kind === "matched" ? v.count.kind === "atLeast" : v.kind === "searching" && model.found > 0;
  return { count: more ? t("saidCountAtLeast", { total }) : total, lines };
}

/**
 * HOW LONG A LIST'S OWN WORDS STAY: a list narrowed by its field is whole again once the person has gone to another
 * place, so that no later letter stays hidden behind a word typed long ago. Search, a new letter and a person's page
 * are left again by a way back to the list, so they keep its words. A press on a place's own entry or its key
 * (`GoHow.whole`) shows the whole place too.
 */
import { useCallback, useLayoutEffect } from "react";
import { useQuickStore } from "@ohmail/app-logic/lists/quick-find";
import type { Route, RouteTarget } from "./contract.js";

const LEADS_BACK: ReadonlySet<Route["place"]> = new Set(["search", "write", "address"]);

/** Answers where a `go` leads, by `keep`; a press on the place itself shows it whole. */
export function useListWords(
  route: Route,
  keep: (here: Route, next: Route) => Route,
): (here: Route, to: RouteTarget, whole?: true) => Route {
  const { leaveQuick, setQuickWords, quickList } = useQuickStore();
  const { place } = route;
  const passing = route.stage !== null || LEADS_BACK.has(place);
  useLayoutEffect(() => {
    if (passing) return;
    leaveQuick(place);
    /* Another tag, or no tag, is another list: its field stands empty, the same list keeps its words. */
    if (place === "tags") quickList(place, route.sub ?? "");
  }, [place, passing, leaveQuick, quickList, route.sub]);
  return useCallback(
    (here, to, whole) => {
      if (whole) setQuickWords(to.place, "");
      return keep(here, { sub: null, open: null, stage: null, words: {}, ...to });
    },
    [keep, setQuickWords],
  );
}

import type { RefObject } from "react";
import type { RowPlace } from "@ohmail/ui/mail";
import { ROUTE_PLACES } from "../../reader/contact/route-sender.js";
import {
  acceptDestOf,
  DECISION_CHORD,
  isSharedDomain,
  PILE_KEY,
  PILE_VERB_KEY,
  viewSender,
  viewRowId,
  type ScreenerView,
} from "@ohmail/app-logic/screener";
import { displayDomainLabel } from "@ohmail/app-logic/text/idn";
import type { useScreener } from "../contract.js";
import type { Text } from "../../text/index.js";

export function shelfFacts(
  row: ScreenerView["rows"][number],
  segment: ScreenerView["segment"],
  model: ReturnType<typeof useScreener>,
  t: Text,
) {
  const sender = viewSender(row);
  const labels = model.refused(viewRowId(row)) ? [t("rowNotSaved")] : [];
  if (segment === "screened") labels.push(t("place.heldLabel", { count: sender.held.length }));
  else if ("pinned" in row && row.pinned) labels.push(t("markedByYou"));
  else {
    const newest = sender.held.at(-1);
    if (sender.detection || (newest && model.wasAutoFiledSpam?.(newest.id))) labels.push(t("autoDetected"));
  }
  if (segment === "spam" && sender.held.length > 1)
    labels.push(t("place.heldLabel", { count: sender.held.length }));
  /* The same order and delimiter as a waiting row's sentence, for the row's spoken description. */
  return { labels, spoken: labels.join(" · ") || undefined };
}

const places = [...ROUTE_PLACES, { dest: "spam", icon: "spam" }] as const;

export function rowPlace(
  deciding: boolean,
  view: ScreenerView,
  model: ReturnType<typeof useScreener>,
  t: Text,
  screening: Text,
  setMenuAt: (at: RefObject<Element | null>) => void,
) {
  /* Where nobody waiting has a suggestion, the rows do not say so one by one. */
  const advised = model.waiting.some((sender) => sender.ai);
  return (row: ScreenerView["rows"][number]): RowPlace | undefined => {
    if (!deciding) return undefined;
    const sender = viewSender(row);
    const waiting = view.segment === "waiting";
    const suggested = waiting ? acceptDestOf(sender) : null;
    const scope = waiting && !sender.conversation ? view.scopeOf(sender) : "sender";
    const claim = waiting && !sender.conversation ? model.unsubClaimOf(sender, scope) : "none";
    /* Where the decision reaches the whole domain, the labels must name whose mail it is about. */
    const condition =
      scope === "domain" && !sender.share && !sender.conversationRest && !isSharedDomain(sender.from.address)
        ? screening("scopeDomain", { domain: displayDomainLabel(sender.from.address) })
        : undefined;
    const choices = places
      .filter(({ dest }) => dest !== view.segment)
      .map(({ dest, icon }) => {
        const word = t(PILE_VERB_KEY[dest]);
        const unsubscribe = (dest === "screened" || dest === "spam") && claim !== "none";
        const move = condition
          ? screening("ruleLine", { condition, place: t(PILE_KEY[dest]) })
          : screening("moveSenderTo", { place: t(PILE_KEY[dest]) });
        const label =
          dest === suggested && !condition
            ? unsubscribe
              ? t(`place.unsub.${dest}${claim === "may_send" ? "Maybe" : ""}`)
              : word
            : unsubscribe
              ? [move, t(claim === "may_send" ? "place.plusUnsubMaybe" : "place.plusUnsub")].join(" · ")
              : move;
        return {
          word,
          icon,
          /* A key pressed in two steps has no spelling in aria-keyshortcuts. */
          shortcut: DECISION_CHORD[dest].includes(" ") ? undefined : DECISION_CHORD[dest],
          suggested: dest === suggested,
          label,
          onPress: () => view.choose(row, dest),
        };
      });
    const accept = choices.find((choice) => choice.suggested);
    const review = waiting && !accept && sender.ai?.dest === "screener" && !sender.ai.noAnswer;
    const choose = {
      label: t(review ? "place.reviewAi" : "place.choose"),
      expanded: view.shown === "row" && view.openId === viewRowId(row),
      onPress: (at: HTMLElement) => {
        setMenuAt({ current: at });
        view.select(viewRowId(row), "row");
      },
    };
    const said =
      view.segment !== "waiting"
        ? PILE_KEY[view.segment]
        : review
          ? "place.reviewAi"
          : advised
            ? "place.chooseWord"
            : null;
    const word = accept?.word ?? (said === null ? "" : t(said));
    return { word, accept, choose, choices };
  };
}

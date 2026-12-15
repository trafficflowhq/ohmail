import type { RefObject } from "react";
import type { RowPlace } from "@ohmail/ui/mail";
import type { ScreenerSenderDTO } from "@ohmail/wire";
import {
  acceptDestOf,
  PILE_VERB_KEY,
  viewSender,
  viewRowId,
  type ScreenerView,
} from "@ohmail/app-logic/screener";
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
  return { labels };
}

export function rowPlace(
  deciding: boolean,
  view: ScreenerView,
  model: ReturnType<typeof useScreener>,
  t: Text,
  setMenuAt: (at: RefObject<Element | null>) => void,
) {
  return (sender: ScreenerSenderDTO): RowPlace | undefined => {
    if (!deciding) return undefined;
    const review = sender.ai?.dest === "screener" && !sender.ai.noAnswer;
    const reviewWord = sender.ai?.modelSpam ? "aiSpamChip" : "place.reviewAi";
    const choose = {
      label: t(review ? reviewWord : "place.choose"),
      expanded: view.shown === "row" && view.openId === sender.id,
      onPress: (at: HTMLElement) => {
        setMenuAt({ current: at });
        view.select(sender.id, "row");
      },
    };
    const dest = acceptDestOf(sender);
    if (dest === null) return { word: t(review ? reviewWord : "place.chooseWord"), choose };
    const demoting = dest === "screened" || dest === "spam";
    const claim = demoting ? model.unsubClaimOf(sender, view.scopeOf(sender)) : "none";
    const word = t(PILE_VERB_KEY[dest]);
    const label = claim === "none" ? word : t(`place.unsub.${dest}${claim === "may_send" ? "Maybe" : ""}`);
    return { word, accept: { label, onPress: () => view.acceptRow(sender.id) }, choose };
  };
}

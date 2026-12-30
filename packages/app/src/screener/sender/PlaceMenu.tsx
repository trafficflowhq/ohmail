/**
 * WHERE THE SENDER'S MAIL GOES, as a menu: from the sentence's place word, or from a row's right click. The five
 * places in their one order with their keys, the suggested one checked with how sure; on the row's menu the card
 * after them. A press is the view's `decide`, the one way a decision leaves.
 */
import type { ScreenerSenderDTO } from "@ohmail/wire";
import { chordMatches } from "@ohmail/app-logic/keys";
import type { KeyboardEvent, RefObject } from "react";
import {
  DECISION_CHORD,
  DECISION_ORDER,
  DECISION_QUIET,
  PILE_VERB_KEY,
  suggestionWords,
  type ScreenerView,
} from "@ohmail/app-logic/screener";
import { Menu, MenuItem, MenuNote } from "@ohmail/ui/base";
import type { Point } from "@ohmail/ui/base";
import { useFrame } from "../../frame/commands.js";
import { useText } from "../../text/index.js";
import { useNoAdvice, useScreener } from "../contract.js";
import { DECISION_ICON } from "../words.js";
import { whoOf } from "./Sentence.js";

export function PlaceMenu({
  view,
  sender,
  anchor,
  belowFrom,
  card,
}: {
  view: ScreenerView;
  sender: ScreenerSenderDTO;
  anchor: RefObject<Element | null> | Point;
  belowFrom?: Element;
  /** The row's menu also opens the card. */
  card?: boolean;
}) {
  const open = view.shown === (card ? "row" : "place");
  const { plan } = useFrame();
  const waiting = view.segment === "waiting";
  const t = useText("screener");
  const screening = useText("screening");
  const words = suggestionWords(sender, useNoAdvice());
  const model = useScreener();
  const scope = view.scopeOf(sender);
  const claim = open && waiting ? model.unsubClaimOf(sender, scope) : "none";
  const unsubscribeNote =
    claim === "none" ? "" : t(claim === "sends" ? "place.plusUnsub" : "place.plusUnsubMaybe");
  const openCard = card && waiting && plan.pointer !== "coarse" ? () => view.show("card") : undefined;
  const cardKey = openCard
    ? (event: KeyboardEvent<HTMLDivElement>) => {
        if (!openCard || event.defaultPrevented || !chordMatches("s", event.nativeEvent)) return false;
        event.preventDefault();
        if (!event.repeat) openCard();
        return true;
      }
    : undefined;
  return (
    <Menu
      initialFocusOnTouch
      avoidReport
      portal
      open={open}
      onClose={() => view.show(null)}
      anchor={anchor}
      belowFrom={belowFrom}
      label={t("rowMoreAria")}
      kind={card ? "context" : undefined}
      fit={card ? "beside" : undefined}
      title={card ? undefined : whoOf(sender)}
      onKey={cardKey}
    >
      {waiting && words.badge === "aiHoldChip" ? (
        <MenuNote>{t(sender.ai?.holdReason && words.reason ? words.reason.key : "aiReviewLine")}</MenuNote>
      ) : null}
      {DECISION_ORDER.filter((dest) => dest !== view.segment).map((dest) => {
        const note = [
          waiting && words.dest === dest && words.sure !== null
            ? t("place.suggested", { sure: words.sure })
            : "",
          DECISION_QUIET.has(dest) ? unsubscribeNote : "",
        ]
          .filter(Boolean)
          .join(" · ");
        return (
          <MenuItem
            key={dest}
            checked={card ? undefined : words.dest === dest}
            icon={DECISION_ICON[dest]}
            label={t(PILE_VERB_KEY[dest])}
            note={note || undefined}
            keyHint={DECISION_CHORD[dest]}
            onPress={() => {
              if (waiting) view.decide(dest, false);
              else if (view.open) view.choose(view.open, dest);
            }}
          >
            {t(PILE_VERB_KEY[dest])}
          </MenuItem>
        );
      })}
      {openCard ? (
        <MenuItem keyHint="s" shortcut="s" opens="dialog" onPress={openCard}>
          {screening("action")}
        </MenuItem>
      ) : null}
    </Menu>
  );
}

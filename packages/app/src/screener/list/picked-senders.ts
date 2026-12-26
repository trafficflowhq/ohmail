import type { KeyBinding } from "@ohmail/app-logic/keys";
import {
  DECISION_ORDER,
  PICKED_SENDERS,
  PILE_VERB_KEY,
  pickedKeys,
  viewSender,
  type DecisionDestination,
  type ScreenerKeyWords,
  type ScreenerState,
  type ScreenerView,
} from "@ohmail/app-logic/screener";
import type { PanelVerb } from "@ohmail/ui/mail";
import { useRowSelection, type RowSelection } from "../../place-list/use-row-selection.js";
import { useText } from "../../text/index.js";
import type { ScreenerSegment } from "../contract.js";
import { keptVerbs } from "../sender/Kept.js";
import { DECISION_ICON } from "../words.js";

/**
 * THE SENDERS TICKED IN THE LIST, by the one selection every list has. While some are ticked the bar and the keys that
 * file decide those, all in one go, and none of them the open sender.
 */
export function usePickedSenders({
  view,
  all,
  segment,
  phone,
  keysHere,
  onPick,
  words,
}: {
  view: ScreenerView;
  /** The Screener's state as it is, whatever the field narrows. */
  all: ScreenerState;
  segment: ScreenerSegment;
  phone: boolean;
  /** The keys are these rows' now: not the server's own Junk folder's, nor an open sender's over the list. */
  keysHere: boolean;
  /** These rows stand under the server's own Junk folder: a tick there brings the list's keys to them. */
  onPick?: () => void;
  words: ScreenerKeyWords;
}) {
  const t = useText("screener");
  /* A sender on the way out is decided already. */
  const rows = view.rows.map(viewSender).filter(({ id }) => !all.isExiting(id));
  const picking = useRowSelection(
    rows,
    {
      scope: segment,
      cursor: phone ? null : view.openId,
      moveTo: phone ? undefined : view.stand,
      keys: keysHere,
      label: t("pickSender"),
    },
    PICKED_SENDERS,
  );
  const selection: RowSelection = {
    ...picking,
    rowProps: (id) => {
      const pick = picking.rowProps(id);
      if (!onPick || !pick.selection) return pick;
      const { onPress } = pick.selection;
      return {
        ...pick,
        selection: {
          ...pick.selection,
          onPress: (extend) => {
            onPick();
            onPress(extend);
          },
        },
      };
    },
  };
  const { decidePicked } = view;
  /* One set per call: a large ticked range must not scan the ids array once per row. */
  const pickedIds = new Set(selection.ids);
  const kept =
    segment === "waiting"
      ? []
      : keptVerbs(
          all,
          segment,
          view.rows.filter((row) => pickedIds.has(viewSender(row).id)),
          t,
        );
  const verbs: PanelVerb[] =
    segment === "waiting"
      ? DECISION_ORDER.map((id, at) => ({
          id,
          /* Every place a sender can go stands on the bar: short of room, the last ones keep their sign alone. */
          rank: 0,
          wordOrder: DECISION_ORDER.length - at,
          icon: DECISION_ICON[id],
          label: t(PILE_VERB_KEY[id]),
          disabled: decidePicked === undefined,
          onPress: () => decidePicked?.(selection.ids, id),
        }))
      : kept;
  /* A section that keeps senders moves them by the verbs of its bar; it marks nothing read. */
  const verb = (dest: DecisionDestination) => kept.find(({ id, disabled }) => id === dest && !disabled);
  const keys = (list: readonly KeyBinding[]) =>
    selection.active
      ? pickedKeys(list, {
          words,
          may: (dest, read) =>
            segment === "waiting" ? decidePicked !== undefined : !read && verb(dest) !== undefined,
          decide: (dest, read) =>
            segment === "waiting" ? decidePicked?.(selection.ids, dest, read) : verb(dest)?.onPress(),
        })
      : [...list];
  return { selection, verbs, keys };
}

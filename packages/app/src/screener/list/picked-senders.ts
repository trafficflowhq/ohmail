import { useOptionalKeyBindings, type KeyBinding } from "@ohmail/app-logic/keys";
import {
  PILE_VERB_KEY,
  pickedKeys,
  viewSender,
  type DecisionDestination,
  type ScreenerKeyWords,
  type ScreenerState,
  type ScreenerView,
} from "@ohmail/app-logic/screener";
import type { PanelVerb } from "@ohmail/ui/mail";
import { useRowSelection } from "../../place-list/use-row-selection.js";
import { useText } from "../../text/index.js";
import type { ScreenerSegment } from "../contract.js";
import { keptVerbs } from "../sender/Kept.js";

const PICK_DECISIONS = [
  { id: "ohbox", icon: "ohbox" },
  { id: "reads", icon: "news" },
  { id: "receipts", icon: "receipts" },
  { id: "screened", icon: "out" },
] as const;

/**
 * THE SENDERS TICKED IN THE LIST. `x` ticks the open one, as it ticks the current letter in every other list. While
 * some are ticked the bar and the keys that file decide those, all in one go, and none of them the open sender.
 */
export function usePickedSenders({
  view,
  all,
  segment,
  phone,
  keysHere,
  words,
}: {
  view: ScreenerView;
  /** The Screener's state as it is, whatever the field narrows. */
  all: ScreenerState;
  segment: ScreenerSegment;
  phone: boolean;
  keysHere: boolean;
  words: ScreenerKeyWords;
}) {
  const t = useText("screener");
  const label = useText("ohbox")("keyPick");
  const current = phone ? null : view.openId;
  const selection = useRowSelection(view.rows.map(viewSender), segment, current);
  const pick = current === null ? undefined : selection.rowProps(current).selection;
  useOptionalKeyBindings(
    keysHere && !view.full
      ? [{ chord: "x", group: "screener", label, disabled: !pick, run: () => pick?.onPress(false) }]
      : [],
  );
  const { decidePicked } = view;
  const kept =
    segment === "waiting"
      ? []
      : keptVerbs(
          all,
          segment,
          view.rows.filter((row) => selection.ids.includes(viewSender(row).id)),
          t,
        );
  const verbs: PanelVerb[] =
    segment === "waiting"
      ? PICK_DECISIONS.map(({ id, icon }) => ({
          id,
          icon,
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

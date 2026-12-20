import type { ActionVisit } from "@ohmail/app-logic/reading";
import type { PanelRoom, Placed, usePanelHints } from "./panel-verbs.js";

/**
 * WHERE ACTION OPENED THE LETTER: the read slot says Done while the letter stands under New, and To Ohbox (`o`, the
 * shipped Move › Ohbox) and Not action (`n`; behind More on a phone) follow it.
 */
export function withAction(
  placed: Placed[],
  action: ActionVisit,
  room: PanelRoom,
  hints: ReturnType<typeof usePanelHints>,
): Placed[] {
  const own: Placed[] = [
    {
      id: "to_ohbox",
      label: action.words.toOhbox,
      icon: "ohbox",
      /* It stands on a phone too, beside Reply and Forward. */
      rank: 0,
      ...hints.toOhbox,
      onPress: () => action.toOhbox(),
    },
    {
      id: "not_action",
      label: action.words.notAction,
      icon: "x",
      rank: 1,
      behind: room === "phone",
      ...hints.notAction,
      onPress: () => action.notAction(),
    },
  ];
  const at = placed.findIndex((verb) => verb.id === "read");
  const done = action.done;
  if (at < 0) return [...placed, ...own];
  const read = placed[at]!;
  if (done !== null) {
    own.unshift({
      id: "action_done",
      behind: room === "phone",
      label: action.words.done,
      icon: "check",
      rank: 0,
      apart: true,
      keepLabel: true,
      ...hints.actionDone,
      onPress: done,
    });
  }
  // Done takes the button. The letter's read state stays available in More.
  return [
    ...placed.slice(0, at),
    done === null ? read : { ...read, behind: true },
    ...own,
    ...placed.slice(at + 1),
  ];
}

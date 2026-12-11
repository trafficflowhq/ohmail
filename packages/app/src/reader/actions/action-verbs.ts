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
  const out = placed.map((verb): Placed => {
    if (verb.id !== "read" || done === null) return verb;
    return {
      ...verb,
      label: action.words.done,
      name: undefined,
      icon: "check",
      /* What the letter asks is the reason it is open here: Done never folds behind More. */
      rank: 0,
      keepLabel: true,
      hotIcon: false,
      widest: undefined,
      keyHint: hints.actionDone.keyHint,
      shortcut: hints.actionDone.shortcut,
      onPress: () => done(),
    };
  });
  return at < 0 ? [...out, ...own] : [...out.slice(0, at + 1), ...own, ...out.slice(at + 1)];
}

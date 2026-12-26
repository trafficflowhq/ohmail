import { isTypingTarget, modGlyph, type KeyBinding } from "@ohmail/app-logic/keys";
import type { Text } from "../text/index.js";

const verbs = { c: "copy", x: "cut", v: "paste", d: "duplicate" } as const;
export type CopyVerb = (typeof verbs)[keyof typeof verbs];

export function copyKeys(
  t: Text,
  run?: (verb: CopyVerb, event: KeyboardEvent) => void,
  available?: (verb: CopyVerb, event: KeyboardEvent) => boolean,
): KeyBinding[] {
  return Object.entries(verbs).map(([letter, verb]) => ({
    chord: "mod+" + letter,
    group: "navigate",
    place: "events",
    label: verb === "duplicate" ? t("edit.duplicate") : t(`actions.${verb}`),
    helpOnly: !run,
    when: (event) => copyVerb(event) === verb && !!available?.(verb, event),
    run: (event) => run?.(verb, event),
  }));
}

export function copyVerb(event: KeyboardEvent): CopyVerb | undefined {
  // A Linux IME reports its converting Ctrl as keyCode 229 with isComposing already false,
  // so the flag alone is not enough here (the chip calls this outside the dispatcher).
  if (
    event.repeat ||
    event.isComposing ||
    event.keyCode === 229 ||
    event.altKey ||
    event.shiftKey ||
    event.metaKey === event.ctrlKey ||
    event.metaKey !== (modGlyph() === "⌘")
  )
    return;
  const letter = event.key?.toLowerCase() ?? "";
  return Object.hasOwn(verbs, letter) ? verbs[letter as keyof typeof verbs] : undefined;
}

export function freeToCopy(event: Event, doc: Document) {
  const target = event.target;
  return (
    !event.defaultPrevented &&
    !isTypingTarget(target) &&
    !(target instanceof Element && target.closest('[contenteditable], [role="menu"], [role="textbox"]')) &&
    !doc.getSelection()?.toString()
  );
}

export function copyHint(mod: string, letter: string) {
  return { keyHint: mod + letter, shortcut: (mod === "⌘" ? "Meta+" : "Control+") + letter };
}

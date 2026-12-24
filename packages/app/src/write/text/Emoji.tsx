import { useState, type KeyboardEvent } from "react";
import { Menu } from "@ohmail/ui/base";
import { COMPOSE_EMOJI } from "@ohmail/app-logic/write/emoji";
import { useText } from "../../text/index.js";
import "./emoji.css";
import type { EditorHandle } from "../ports.js";

const COLUMNS = 8;
const STEP: Readonly<Partial<Record<string, number>>> = {
  ArrowLeft: -1,
  ArrowRight: 1,
  ArrowUp: -COLUMNS,
  ArrowDown: COLUMNS,
};

function moveEmoji(event: KeyboardEvent<HTMLDivElement>): boolean {
  const step = STEP[event.key];
  if (typeof step !== "number") return false;
  const choices = [...event.currentTarget.querySelectorAll<HTMLElement>(".write-emoji-button")];
  const at = choices.findIndex((button) => button === event.target);
  event.preventDefault();
  choices[at < 0 ? 0 : at + step]?.focus();
  return true;
}

/** Both editors insert through their existing caret and undo path. */
export function useEmoji(handle: EditorHandle | null, locked: boolean) {
  const text = useText("write");
  const label = text("marks.emoji");
  const [picker, setPicker] = useState<{ anchor: HTMLElement; keyboard: boolean } | null>(null);
  const open = picker !== null && handle !== null && !locked;
  const close = () => setPicker(null);
  const show = (anchor: HTMLElement, keyboard: boolean) => {
    if (!locked && handle !== null) setPicker({ anchor, keyboard });
  };
  return {
    control: {
      label,
      disabled: locked,
      expanded: open,
      onPress: (anchor: HTMLElement) => show(anchor, false),
      onKeyboardPress: (anchor: HTMLElement) => show(anchor, true),
    },
    menu: open ? (
      <Menu
        open
        portal
        label={label}
        title={label}
        anchor={picker.anchor}
        initialFocusOnTouch={picker.keyboard}
        onClose={close}
        onKey={moveEmoji}
        up
      >
        <div
          className="write-emoji-grid"
          role="group"
          aria-label={label}
          style={{ gridTemplateColumns: `repeat(${COLUMNS}, minmax(0, 1fr))` }}
        >
          {COMPOSE_EMOJI.map(([emoji, name]) => (
            <button
              className="write-emoji-button"
              type="button"
              role="menuitem"
              tabIndex={-1}
              key={name}
              aria-label={text(`marks.emojiNames.${name}`)}
              aria-description={`:${name}:`}
              data-tip={`:${name}:`}
              onClick={() => {
                close();
                handle.focus({ preventScroll: true });
                handle.insert({ text: emoji, html: "" }, "atCaret", {
                  preserveNativeSelection: true,
                  separateHistory: true,
                });
              }}
            >
              {emoji}
            </button>
          ))}
        </div>
      </Menu>
    ) : null,
  };
}

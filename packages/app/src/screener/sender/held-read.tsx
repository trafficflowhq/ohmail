import {
  ariaShortcut,
  chordKeys,
  useBinding,
  useModGlyph,
  useOptionalKeyBindings,
} from "@ohmail/app-logic/keys";
import { markSeenOver } from "@ohmail/app-logic/reader";
import { viewSender, type ScreenerView } from "@ohmail/app-logic/screener";
import { MenuItem } from "@ohmail/ui/base";
import { usePressWhereOn } from "../../frame/room.js";
import { useText } from "../../text/index.js";

/** The letter the Screener opened, without making a decision about its sender. */
export function useHeldRead(view: ScreenerView) {
  const press = usePressWhereOn();
  const t = useText("reader");
  const held = view.open === null ? [] : viewSender(view.open).held;
  const letter = held.find((item) => item.id === view.enteredLetter) ?? held.at(-1);
  const reading = letter?.unread === true;
  const label = t(reading ? "verb.markRead" : "verb.markUnread");
  const chord = reading ? "shift+i" : "u";
  const mark = () => {
    if (letter && press) void markSeenOver(press)([letter.id], !reading);
  };
  const available = press !== null && letter?.unread !== undefined;
  useOptionalKeyBindings(
    available ? [{ chord, group: "message", label, run: mark, disabled: view.shown !== null }] : [],
  );
  const binding = useBinding(chord);
  const mod = useModGlyph();
  if (!available) return null;
  return (
    <MenuItem
      icon={reading ? "read" : "unread"}
      keyHint={binding ? chordKeys(binding.chord, mod).join(" ") : undefined}
      shortcut={binding ? ariaShortcut(binding.chord, mod) : undefined}
      onPress={() => {
        view.show(null);
        mark();
      }}
    >
      {label}
    </MenuItem>
  );
}

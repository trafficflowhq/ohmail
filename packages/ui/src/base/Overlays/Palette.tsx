import { memo, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import type { IconName } from "../../icons/Icon.js";
import { Empty } from "../Feedback/Empty.js";
import { KeyHint } from "../Primitives/KeyHint.js";
import { consumeFirstPress, isComposingKey } from "./composing-key.js";
import { revealMarked } from "./palette-reveal.js";
import "./menu.css";
import { Overlay } from "./Overlay.js";
import "./palette.css";
import { PaletteRow } from "./PaletteRow.js";

/* In a long list an arrow moves only two rows; the rest keep what they already drew. */
const CommandRow = memo(PaletteRow);

export interface PaletteCommand {
  id: string;
  label: string;
  icon: IconName;
  /** The keys that run it without the palette, each as it is printed: a chord is several. */
  keys?: readonly string[];
  disabled?: boolean;
}

export interface PaletteProps {
  open: boolean;
  onClose: () => void;
  /** Its name, and the name of the line you type on. */
  label: string;
  inputLabel: string;
  placeholder: string;
  /** What is typed. The app narrows the commands to it. */
  query: string;
  onQuery: (query: string) => void;
  commands: readonly PaletteCommand[];
  onRun: (id: string) => void;
  /** What stands there when nothing matches. */
  empty: string;
  /** The palette's own key, at the end of the line. Not on touch. */
  keyHint?: string;
  /** What the keys do, under the list: the keys and one word each. Not on touch. */
  foot?: readonly { keys: readonly string[]; label: string }[];
  /** A key the app answers while it stands open, as its own key that shuts it. True: taken. */
  onKey?: (e: KeyboardEvent<HTMLDivElement>) => boolean;
}

/** One command's option id: named by the command, so filtering that moves a command keeps the name a reader follows. */
function optionId(prefix: string, commandId: string) {
  let safe = "";
  for (const ch of commandId) safe += ch === "%" || /\s/.test(ch) ? encodeURIComponent(ch) : ch;
  return `${prefix}${safe}-option`;
}

/**
 * The mark is one command's id with the query and the open state it was held under: a row inserted
 * above never takes it; a change of query or the close starts again at the first command.
 */
interface Mark {
  open: boolean;
  query: string;
  id: string | null;
}

/**
 * Every command, on one line you type on. The arrows move through the list while the keys stay in
 * the line; Enter runs the one that is marked; Esc and a press beside it close it.
 */
export function Palette(props: PaletteProps) {
  const {
    open,
    onClose,
    label,
    inputLabel,
    placeholder,
    query,
    onQuery,
    commands,
    onRun,
    empty,
    keyHint,
    foot,
    onKey,
  } = props;
  const list = useRef<HTMLDivElement | null>(null);
  const id = useId();
  const [mark, setMark] = useState<Mark>({ open, query, id: null });
  /* The mark stands while it is open, on the same query and the command still stands; else the first. */
  const held =
    mark.open === open && mark.query === query && mark.id !== null && commands.some((c) => c.id === mark.id)
      ? mark.id
      : (commands[0]?.id ?? null);
  if (mark.open !== open || mark.query !== query || mark.id !== held) setMark({ open, query, id: held });
  const found = commands.findIndex((c) => c.id === held);
  const at = found < 0 ? 0 : found;
  useLayoutEffect(() => {
    const box = list.current;
    /* The marked row is kept in sight; the list moves by no more than it must. */
    revealMarked(box);
    /* The box can shrink around a still-open list: watch it so the mark stays in sight. */
    const watcher =
      box && typeof ResizeObserver === "function" ? new ResizeObserver(() => revealMarked(box)) : null;
    if (box && watcher) watcher.observe(box);
    return () => watcher?.disconnect();
  }, [at, commands, open]);

  const keys = (e: KeyboardEvent<HTMLDivElement>) => {
    /* Mid-composition the browser owns the key: leave it alone, no preventDefault. */
    if (isComposingKey(e.nativeEvent)) return true;
    if (onKey?.(e)) return true;
    /* A chord belongs to the browser or the assistive technology: only plain keys act here. */
    if (e.defaultPrevented || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return false;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (commands.length) {
        const next = commands[(at + (e.key === "ArrowDown" ? 1 : commands.length - 1)) % commands.length]!;
        setMark({ open, query, id: next.id });
      }
      return true;
    }
    if (e.key !== "Enter") return false;
    if (!consumeFirstPress(e)) return true;
    const command = commands[at];
    if (command && !command.disabled) onRun(command.id);
    return true;
  };

  return (
    <Overlay
      open={open}
      onClose={onClose}
      label={label}
      className="oh-palette"
      scrimMotion="together"
      place="top"
      first={(box) => box.querySelector<HTMLElement>("input")}
      onKey={keys}
    >
      <div className="oh-palette-head">
        <input
          className="oh-control oh-display oh-palette-input"
          type="text"
          role="combobox"
          aria-label={inputLabel}
          aria-expanded="true"
          aria-controls={id}
          aria-activedescendant={commands.length ? optionId(id, commands[at]!.id) : undefined}
          aria-autocomplete="list"
          value={query}
          placeholder={placeholder}
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => onQuery(e.currentTarget.value)}
        />
        {keyHint ? <KeyHint shown>{keyHint}</KeyHint> : null}
      </div>
      <div ref={list} id={id} className="oh-palette-list" role="listbox" aria-label={label}>
        {commands.length ? (
          commands.map((c, i) => (
            <CommandRow key={c.id} id={optionId(id, c.id)} command={c} marked={i === at} onRun={onRun} />
          ))
        ) : (
          <div aria-hidden>
            <Empty label={empty} />
          </div>
        )}
      </div>
      {/* The empty word for speech only; the visible copy stays silent. */}
      <span className="oh-vh" role="status">
        {commands.length ? "" : empty}
      </span>
      {foot?.length ? (
        <footer className="oh-palette-foot">
          {foot.map((f) => (
            <span key={f.label} className="oh-palette-hint">
              {f.keys.map((k) => (
                <KeyHint key={k} shown>
                  {k}
                </KeyHint>
              ))}
              {f.label}
            </span>
          ))}
        </footer>
      ) : null}
    </Overlay>
  );
}

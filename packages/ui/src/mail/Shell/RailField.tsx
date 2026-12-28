import { useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { tagDot } from "../../base/Primitives/hue.js";
import { consumeFirstPress, isComposingKey } from "../../base/Overlays/composing-key.js";
import { folderFindEnter } from "../../base/row-open-key.js";
import { Icon, type IconName } from "../../icons/Icon.js";
import "./rail-entry.css";

export interface RailFieldProps {
  /** Its name for a screen reader: "New tag". It is not drawn; the placeholder says what to type. */
  label: string;
  /** What it asks for while it is empty: "Name a new tag…". */
  placeholder?: string;
  /** The dot before it: the hue the named tag will wear, on the ring, in degrees. */
  hue?: number;
  /** Its sign in place of a dot, where what is named is no tag (a folder). */
  icon?: IconName;
  /** The name it starts from, chosen whole (a rename). */
  value?: string;
  /** Enter on a name: the name, without the space around it. What holds the field takes it away, or refuses. */
  onCommit: (name: string) => void;
  problem?: (name: string) => string | undefined;
  maxLength?: number;
  /** Escape, or Enter on nothing: nothing is named. */
  onCancel: () => void;
  /** The blur on an empty field ends the naming; a holder may give it another way back than the key's. */
  onBlurCancel?: () => void;
}

/**
 * A line of the rail a name is typed into, where the line that adds one stood ("New tag"). It takes the keys as
 * it appears and stands until what holds it takes it away: on a name, or on nothing.
 */
export function RailField({
  label,
  placeholder,
  hue,
  icon,
  value = "",
  onCommit,
  onCancel,
  onBlurCancel = onCancel,
  problem,
  maxLength,
}: RailFieldProps) {
  const [draft, setDraft] = useState(value);
  const reason = problem?.(draft.trim());
  const hint = useId();
  const field = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    field.current?.focus({ preventScroll: true });
    field.current?.select();
  }, []);
  const keys = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      /* Enter with a modifier held belongs to the browser: only an unheld first press names. */
      if (!folderFindEnter(event)) return;
      const name = event.currentTarget.value.trim();
      if (!name) onCancel();
      else if (!problem?.(name)) onCommit(name);
    } else if (event.key === "Escape") {
      /* A press the page has already refused belongs elsewhere; so does one that ends a word being composed (keyCode 229). */
      if (event.defaultPrevented || isComposingKey(event.nativeEvent)) return;
      /* It ends the naming and nothing else: what stands around the rail does not hear it. */
      event.stopPropagation();
      if (consumeFirstPress(event)) onCancel();
    }
  };
  const style = hue === undefined ? undefined : ({ "--oh-railentry-dot": tagDot(hue) } as CSSProperties);
  return (
    <>
      <span className="oh-railfield" style={style}>
        {icon ? (
          <span className="oh-railentry-sign">
            <Icon name={icon} size={16} />
          </span>
        ) : (
          <i className="oh-railentry-dot" />
        )}
        <input
          ref={field}
          type="text"
          className="oh-control oh-railfield-input"
          aria-label={label}
          placeholder={placeholder}
          autoComplete="off"
          maxLength={maxLength}
          defaultValue={value}
          aria-invalid={reason ? true : undefined}
          aria-describedby={reason ? hint : undefined}
          onChange={(event) => setDraft(event.currentTarget.value)}
          onBlur={(event) => {
            const input = event.currentTarget;
            setTimeout(() => {
              if (input.isConnected && input.ownerDocument.activeElement !== input && !input.value.trim())
                onBlurCancel();
            }, 0);
          }}
          spellCheck={false}
          onKeyDown={keys}
        />
      </span>
      <p className={reason ? "oh-text oh-railnote" : "oh-vh"} id={hint} role="status">
        {reason}
      </p>
    </>
  );
}

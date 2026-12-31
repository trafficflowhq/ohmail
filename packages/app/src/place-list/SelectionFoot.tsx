/**
 * THE FOOT OF A LIST WHILE ROWS ARE PICKED, the same one in every list: the count that lets go, the verbs in the
 * place's order, and More with what has no room on the bar. A list keeps `SelectionFoot` mounted, which says the count.
 * While it stands the bar has the dock's room on a phone, and the way back lets the rows go.
 */
import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { Menu, MenuItem } from "@ohmail/ui/base";
import { SelectionBar, type PanelVerb } from "@ohmail/ui/mail";
import { useSelectionBar } from "../frame/commands.js";
import { useLocale, useText } from "../text/index.js";
import type { RowSelection } from "./use-row-selection.js";
import "./place-list.css";

/** How many rows are picked, as the person picked them, and the way to let them go. */
export type Picked = Pick<RowSelection, "count" | "clear">;

export function SelectionFoot({
  selection,
  children,
}: {
  selection: Pick<Picked, "count">;
  children: ReactNode;
}) {
  const t = useText("ohbox");
  const { count } = selection;
  // Keep the last count in the region after the selection empties, so the clearing is announced.
  const [wasPicked, setWasPicked] = useState(count > 0);
  useEffect(() => {
    if (count > 0) setWasPicked(true);
  }, [count]);
  return (
    <>
      <span className="oh-vh" aria-live="polite" aria-atomic="true">
        {count > 0 || wasPicked ? t("picked", { count }) : ""}
      </span>
      {count > 0 ? children : null}
    </>
  );
}

export interface SelectionActionsProps {
  selection: Picked;
  verbs: readonly PanelVerb[];
  /** What only ever stands behind More, after the verbs that folded there. */
  behind?: readonly PanelVerb[];
  keysShown?: boolean;
  /** The foot itself, where the place opens its questions from it. */
  foot?: RefObject<HTMLDivElement | null>;
  children?: ReactNode;
}

export function SelectionActions({
  selection: { count, clear },
  verbs,
  behind = [],
  keysShown,
  foot: handed,
  children,
}: SelectionActionsProps) {
  const t = useText("ohbox");
  const locale = useLocale();
  const [more, setMore] = useState<{ trigger: HTMLElement; keyboard: boolean } | null>(null);
  const [folded, setFolded] = useState<readonly string[]>([]);
  const own = useRef<HTMLDivElement>(null);
  const foot = handed ?? own;
  useSelectionBar(true, clear);
  return (
    <div ref={foot} className="pl-selection-foot" tabIndex={-1}>
      <SelectionBar
        label={t("bar.label")}
        announceCount={false}
        count={{
          count: count.toLocaleString(locale),
          word: t("pickedWord"),
          label: t("pickedAria", { count }),
          onClear: clear,
        }}
        verbs={verbs}
        onFold={setFolded}
        more={{
          label: t("actionMore"),
          behind: behind.length > 0,
          expanded: more !== null,
          onPress: (trigger, event) =>
            setMore((open) => (open ? null : { trigger, keyboard: event.detail === 0 })),
        }}
        keysShown={keysShown}
      />
      <Menu
        avoidReport
        open={more !== null}
        onClose={() => setMore(null)}
        anchor={foot}
        returnFocus={more?.trigger}
        initialFocusOnTouch={more?.keyboard}
        up
        right
        label={t("actionMore")}
      >
        {[...verbs.filter(({ id }) => folded.includes(id)), ...behind].map((verb) => (
          <MenuItem
            key={verb.id}
            icon={verb.icon}
            keyHint={verb.keyHint}
            shortcut={verb.shortcut}
            disabled={verb.disabled}
            opens={verb.dialog ? "dialog" : verb.opens}
            description={verb.disabledHint}
            onPress={() => {
              setMore(null);
              /* More may fold away with the menu; the foot stays, and a question opened from it stands there. */
              if (foot.current) verb.onPress?.(foot.current);
            }}
          >
            {verb.label}
          </MenuItem>
        ))}
      </Menu>
      {children}
    </div>
  );
}

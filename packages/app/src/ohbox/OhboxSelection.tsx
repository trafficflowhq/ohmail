/**
 * THE VERBS OVER THE PICKED ROWS, at the list's foot: the count that lets go, Read, Unread, Later, Park, Move,
 * Screening, and Delete behind More. A verb the bar has no room for (a phone's width, a narrow list column) stands
 * behind More too, before Delete. Move, Screening and Delete ask first, in the kit's one menu; which question
 * stands is the model's (`pickPanel`), so the keys m, s and d open the same ones and Escape closes them.
 */
import { useRef, useState } from "react";
import { useModGlyph } from "@ohmail/app-logic/keys";
import type { OhboxListModel } from "@ohmail/app-logic/ohbox";
import { EndDot, Menu, MenuItem } from "@ohmail/ui/base";
import { SelectionBar } from "@ohmail/ui/mail";
import { useForwardSelection } from "../place-list/use-forward-selection.js";
import { useText } from "../text/index.js";
import type { OhboxBeside } from "./beside.js";
import { OhboxMoveAsk } from "./OhboxMoveAsk.js";
import { useSelectionVerbs, selectionHint } from "./selection-verbs.js";

export function OhboxSelection({
  model,
  beside,
  phone,
}: {
  model: OhboxListModel;
  beside: OhboxBeside;
  phone: boolean;
}) {
  const t = useText("ohbox");
  const reader = useText("reader");
  const mod = useModGlyph();
  const foot = useRef<HTMLDivElement>(null);
  const cancelDelete = useRef<HTMLButtonElement>(null);
  const [more, setMore] = useState<{ trigger: HTMLElement; keyboard: boolean } | null>(null);
  const [folded, setFolded] = useState<readonly string[]>([]);
  const filingHint = model.pickedReplyCopyPending ? reader("replyCopyWaiting") : undefined;
  const filingHold = filingHint ? { disabled: true, disabledHint: filingHint } : {};
  const others = useSelectionVerbs(model, t, foot, mod, filingHold);
  const forward = useForwardSelection(model.pickedIds, model.clearPicked, () =>
    [...model.groupedResurfaced, ...model.groupedNew, ...model.groupedPrev]
      .filter(({ members }) => members.length > 1 && members.every(({ id }) => model.picked.has(id)))
      .map(({ face }) => face.id),
  );
  const verbs = forward ? [forward, ...others] : others;
  /* The rows picked, as the person picked them: a folded conversation is one. Delete asks over the letters. */
  const count = model.pickedRowCount;
  const deletePrompt = t("bulkDeleteAsk", { count: model.pickedIds.length });
  const close = () => model.setPickPanel(null);
  return (
    <div className="ob-foot" ref={foot} tabIndex={-1}>
      {filingHint ? (
        <div className="oh-text" role="status" title={filingHint}>
          {reader("replyCopySending")}
        </div>
      ) : null}
      <SelectionBar
        label={t("bar.label")}
        announceCount={false}
        count={{
          count: String(count),
          word: t("pickedWord"),
          label: t("pickedAria", { count }),
          onClear: model.clearPicked,
        }}
        verbs={verbs}
        onFold={setFolded}
        more={{
          label: t("actionMore"),
          behind: true,
          expanded: more !== null,
          onPress: (trigger, event) =>
            setMore((open) => (open ? null : { trigger, keyboard: event.detail === 0 })),
        }}
        keysShown={beside.keysShown}
      />
      <OhboxMoveAsk model={model} foot={foot} phone={phone} />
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
        {/* What folded out of the bar, in the bar's order, then what only ever stands here. */}
        {verbs
          .filter((verb) => folded.includes(verb.id))
          .map((verb) => (
            <MenuItem
              key={verb.id}
              icon={verb.icon}
              keyHint={verb.keyHint}
              shortcut={verb.shortcut}
              disabled={verb.disabled}
              description={verb.disabledHint}
              onPress={() => {
                setMore(null);
                if (foot.current) verb.onPress?.(foot.current);
              }}
            >
              {verb.label}
            </MenuItem>
          ))}
        <MenuItem
          icon="trash"
          {...selectionHint(model, t("keySelDeleteAsk"), mod)}
          onPress={() => {
            setMore(null);
            model.requestDeletePicked();
          }}
        >
          {t("actionDelete")}
        </MenuItem>
      </Menu>
      <Menu
        portal={phone}
        avoidReport
        open={model.pickPanel?.kind === "delete"}
        onClose={close}
        anchor={foot}
        up
        kind="ask"
        initialFocus={cancelDelete}
        label={deletePrompt}
      >
        <h4 className="oh-text oh-menu-title">
          <EndDot kind="hot">{deletePrompt.slice(0, -1)}</EndDot>
        </h4>
        <MenuItem onPress={model.confirmDeletePicked}>{t("deleteConfirm")}</MenuItem>
        <MenuItem ref={cancelDelete} onPress={close}>
          {t("moveCancel")}
        </MenuItem>
      </Menu>
    </div>
  );
}

/**
 * A TAG'S TWO QUESTIONS. Rename: a field whose Save stands only for a new name no other tag has. Delete: what it
 * takes off, and that the letters stay where they are, said before it is asked.
 */
import type { TagEntity as TagDTO } from "@ohmail/wire";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { chordMatches } from "@ohmail/app-logic/keys";
import type { TagsModel } from "@ohmail/app-logic/tags";
import { Button, Dialog, Field } from "@ohmail/ui/base";
import "./tags.css";
import { useText } from "../text/index.js";
import { tagNameTooLong } from "./name-length.js";

/**
 * Rename takes the second line of the list head. The field takes focus and Enter saves.
 */
export function TagRename({
  tag,
  model,
  close,
}: {
  tag: TagDTO;
  model: Pick<TagsModel, "judge" | "rename">;
  close: () => void;
}) {
  const t = useText("tags");
  const [draft, setDraft] = useState(tag.name);
  const answer = model.judge(tag.id, draft);
  /* The service refuses a name over the ceiling after collapsing spaces; a name over it stays
     unsavable so the field stays open for correction, and the reason is said beside the field. */
  const tooLong = answer.kind === "save" && tagNameTooLong(answer.name);
  const hintId = useId();
  const savable = answer.kind === "save" && !tooLong ? answer.name : null;
  const save = () => {
    if (savable === null) return;
    model.rename(tag.id, savable);
    close();
  };
  const field = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);
  useLayoutEffect(() => {
    field.current?.focus({ preventScroll: true });
    field.current?.select();
  }, []);
  return (
    <div
      className="tg-rename"
      onKeyDown={(e) => {
        /* A key of a word being composed is the input method's: its Escape takes back a candidate
           and must not close the rename and lose the edit. */
        if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
        if (!chordMatches("Escape", e.nativeEvent)) return;
        e.preventDefault();
        e.stopPropagation();
        close();
      }}
    >
      <Field
        ref={field}
        label={t("rename.field")}
        value={draft}
        onChange={setDraft}
        onEnter={save}
        refusal={answer.kind === "taken" ? t("rename.taken", { name: answer.name }) : undefined}
        aria-describedby={tooLong ? hintId : undefined}
      />
      <span id={hintId} className="oh-vh" role="status">
        {tooLong ? t("rename.tooLong") : ""}
      </span>
      <Button kind="ink" disabled={savable === null} onPress={save}>
        {t("rename.save")}
      </Button>
      <Button kind="quiet" keyHint="Esc" shortcut="Escape" onPress={close}>
        {t("rename.cancel")}
      </Button>
    </div>
  );
}

export function TagDelete({
  tag,
  model,
  close,
  returnFocus,
}: {
  tag: TagDTO;
  model: Pick<TagsModel, "countOf" | "remove">;
  close: () => void;
  returnFocus?: () => HTMLElement | null;
}) {
  const t = useText("tags");
  const count = model.countOf(tag.id);
  return (
    <Dialog
      open
      kind="delete"
      returnFocus={returnFocus}
      onClose={close}
      title={t("delete.title", { name: tag.name })}
      line={count === 0 ? t("delete.nothing") : t("delete.stay", { count })}
      confirm={{
        label: t("delete.confirm"),
        onPress: () => {
          model.remove(tag.id);
          close();
        },
      }}
      cancel={{ label: t("delete.cancel") }}
    />
  );
}

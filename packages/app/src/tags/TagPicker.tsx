import { useRef, useState } from "react";
import { displayNameKey } from "@ohmail/app-logic/text";
import type { TagEntity as TagDTO } from "@ohmail/wire";
import { Field, Menu, MenuItem, MenuNote, type MenuProps } from "@ohmail/ui/base";
import { newTagName } from "../settings/tags/model.js";
import { useText } from "../text/index.js";
import { searchForms } from "../text/search-forms.js";
import { tagHue } from "./colours.js";
import { tagNameTooLong } from "./name-length.js";

// An imported name may hold repeated spaces; compare the way the server looks a name up.
// The NFC form catches names whose accent was typed as a combining mark; folded catches sigma and ss spellings.
const normalized = (name: string) => searchForms(name.trim().replace(/\s+/g, " "));

// The ordered whitespace runs of a value; two spellings of one name differ only in these.
const runs = (value: string) => JSON.stringify(value.trim().match(/\s+/gu) ?? []);

// The name as it reads on screen: hidden break controls go, an all-invisible name keeps its own form.
const visible = (nfc: string) => displayNameKey(nfc) || nfc;

/** The typed name once in every form the ranking compares it against. */
type Typed = {
  readonly sought: { readonly plain: string; readonly nfc: string; readonly folded: string };
  readonly typed: { readonly plain: string; readonly nfc: string; readonly folded: string };
  readonly runs: string;
  readonly visible: string;
};

// Rank the shown names: exact spelling first, then folded; a folded match whose typed whitespace
// runs agree ranks one better, so spacing-telling imports stay apart. Ties keep the earlier name.
const rankOf = (name: string, typed: Typed) => {
  const raw = searchForms(name);
  const form = normalized(name);
  const folded = form.folded === typed.sought.folded;
  const checks = [
    raw.plain === typed.typed.plain,
    raw.nfc === typed.typed.nfc,
    form.nfc === typed.sought.nfc || (visible(form.nfc) === typed.visible && runs(name) === typed.runs),
    folded && runs(name) === typed.runs,
    folded,
    true,
  ];
  return checks.findIndex(Boolean) + 1;
};

export function TagPicker({
  anchor,
  point,
  resolveReturnFocus,
  tags,
  assigned,
  onToggle,
  onCreate,
  onClose,
}: {
  anchor: MenuProps["returnFocus"] | null;
  point?: { x: number; y: number };
  /** Picks the return control at close, live: a row gone by then leaves the keys to the anchor. */
  resolveReturnFocus?: MenuProps["resolveReturnFocus"];
  tags: readonly TagDTO[];
  assigned: readonly string[];
  onToggle: (id: string, assigned: boolean) => void;
  onCreate?: (name: string) => void;
  onClose: () => void;
}) {
  const t = useText("tag");
  const tagsWords = useText("tags");
  const field = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const draft = newTagName(tags, query);
  const sought = searchForms(draft?.name ?? "");
  const shown = tags.filter(({ name }) => {
    const form = normalized(name);
    return (
      form.plain.includes(sought.plain) ||
      form.nfc.includes(sought.nfc) ||
      form.folded.includes(sought.folded)
    );
  });
  const typed: Typed = {
    sought,
    typed: searchForms(query.trim()),
    runs: runs(query),
    visible: visible(sought.nfc),
  };
  let best: TagDTO | undefined;
  let bestRank = 7;
  for (const tag of shown) {
    const rank = rankOf(tag.name, typed);
    if (rank < bestRank) {
      best = tag;
      bestRank = rank;
    }
  }
  // A folded spelling alone is not enough to say the typed name is taken: keep Create.
  // A name over the service's ceiling is refused there, so no Create stands; the rename field's
  // sentence for it says why, in the place the line would have stood.
  const over = draft !== null && !draft.taken && tagNameTooLong(draft.name);
  const create =
    onCreate && draft && !draft.taken && !over && (best === undefined || bestRank > 3) ? draft.name : null;
  const toggle = (id: string) => onToggle(id, !assigned.includes(id));
  return (
    <Menu
      open
      label={t("pickerAria")}
      title={t("pickerTitle")}
      anchor={point ?? anchor ?? undefined}
      returnFocus={point ? (anchor ?? undefined) : undefined}
      resolveReturnFocus={resolveReturnFocus}
      up={!point}
      right={!point}
      fit="whole"
      initialFocus={field}
      initialFocusOnTouch={false}
      // menuKeys owns the field keys (composition, caret, arrows); a false keeps the
      // menu propagation boundary without claiming any key.
      onKey={() => false}
      onClose={onClose}
    >
      <Field
        ref={field}
        row
        bare
        label={t("pickerPlaceholder")}
        placeholder={t("pickerPlaceholder")}
        value={query}
        onChange={setQuery}
        onEnter={() => {
          const first = best ?? shown[0];
          if (first) toggle(first.id);
          else if (create) onCreate?.(create);
        }}
      />
      <div onFocus={(e) => (e.target as HTMLElement).scrollIntoView?.({ block: "nearest" })}>
        {shown.map((tag) => (
          <MenuItem
            key={tag.id}
            checked={assigned.includes(tag.id)}
            many
            hue={tagHue(tag.hue)}
            onPress={() => toggle(tag.id)}
          >
            {tag.name}
          </MenuItem>
        ))}
        {create ? (
          <MenuItem icon="plus" onPress={() => onCreate?.(create)}>
            {t("pickerCreate", { name: create })}
          </MenuItem>
        ) : over ? (
          <MenuNote>{tagsWords("rename.tooLong")}</MenuNote>
        ) : tags.length === 0 && sought.plain === "" ? (
          <MenuNote>{t("pickerNone")}</MenuNote>
        ) : null}
      </div>
    </Menu>
  );
}

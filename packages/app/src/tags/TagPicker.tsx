import { useRef, useState } from "react";
import type { TagEntity as TagDTO } from "@ohmail/wire";
import { Field, Menu, MenuItem, MenuNote, type MenuProps } from "@ohmail/ui/base";
import { newTagName } from "../settings/tags/model.js";
import { useText } from "../text/index.js";
import { searchForms } from "../text/search-forms.js";
import { tagHue } from "./colours.js";

// An imported name may hold repeated spaces; compare the way the server looks a name up.
// The NFC form catches names whose accent was typed as a combining mark; folded catches sigma and ss spellings.
const normalized = (name: string) => searchForms(name.trim().replace(/\s+/g, " "));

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
  const field = useRef<HTMLInputElement>(null);
  const options = useRef<HTMLDivElement>(null);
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
  const exact = shown.find(({ name }) => normalized(name).nfc === sought.nfc);
  const create = onCreate && draft && !draft.taken && !exact ? draft.name : null;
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
      onKey={(e) => {
        if (e.target !== field.current) return false;
        // keyCode 229 marks an input method that does not set isComposing; its keys stay with the field.
        if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229 || e.key === "Home" || e.key === "End")
          return true;
        if (e.key !== "ArrowUp") return false;
        e.preventDefault();
        options.current?.querySelector<HTMLElement>('[role^="menuitem"]:last-child')?.focus();
        return true;
      }}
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
          const typed = query.trim().toLowerCase();
          const literal = shown.find(({ name }) => name.toLowerCase() === typed);
          const first = literal ?? exact ?? shown[0];
          if (first) toggle(first.id);
          else if (create) onCreate?.(create);
        }}
      />
      <div ref={options} onFocus={(e) => (e.target as HTMLElement).scrollIntoView?.({ block: "nearest" })}>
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
        ) : tags.length === 0 && sought.plain === "" ? (
          <MenuNote>{t("pickerNone")}</MenuNote>
        ) : null}
      </div>
    </Menu>
  );
}

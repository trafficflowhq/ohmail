/**
 * WHAT NARROWS THE RESULTS: who sent it and where it is (what the answer counted), each a control that opens its short list with the counts
 * the answer gave; with files, a switch. Once one is set it carries its way off, and a press takes it off. Counted
 * over the whole match set where the store answered, else over what the device painted.
 */
import { useRef, useState, type ReactNode } from "react";
import type { SearchFacetGroup, SearchFacetItem, SearchListModel } from "@ohmail/app-logic/search";
import { Button, Menu, MenuItem, useReplacementFocus } from "@ohmail/ui/base";
import { useLocale, useText } from "../text/index.js";
import type { SearchBeside } from "./beside.js";

export function SearchFilters({
  model,
  beside,
  more,
}: {
  model: SearchListModel;
  beside: SearchBeside;
  /**
   * The question's own filters, after the answer's (Unread, the days) where the host's server takes them. From is then
   * the person's (`SearchPersonRow`), and the answer's sender facet is not offered beside it.
   */
  more: ReactNode;
}) {
  const t = useText("search");
  const nameOf = (it: SearchFacetItem): string =>
    it.pick.group === "folder" ? beside.words.placeOfFolder(it.pick.key) : it.label;
  const group = (g: SearchFacetGroup["group"]) => model.facets.find((x) => x.group === g);
  const tagTitle = useText("tags")("title");
  const tags = group("tag");
  const from = group("from");
  const folder = group("folder");
  const files = group("refine")?.items[0];
  // Both rows keep their place: a refresh that empties a list or turns a button off leaves the keys on the body, and the field takes them back.
  const boxReturn = (host: HTMLElement) =>
    getComputedStyle(host).getPropertyValue("--oh-touch").trim() === "1"
      ? undefined
      : (model.boxRef.current ?? undefined);
  const refine = useRef<HTMLDivElement>(null);
  const refineFocus = useReplacementFocus(refine, boxReturn, undefined, true);
  const person = useRef<HTMLDivElement>(null);
  const personFocus = useReplacementFocus(person, boxReturn, undefined, true);
  const fromPicker = (
    <FacetMenu
      word={t("facetFrom")}
      title={t("facetFrom")}
      items={from?.items ?? []}
      nameOf={nameOf}
      pick={model.pick}
      fallback={model.boxRef}
      {...(more !== null ? { clearFocus: model.boxRef } : {})}
    />
  );
  return (
    <>
      {more === null ? (
        <div
          ref={person}
          {...personFocus}
          className="sr-filters"
          data-filter-row=""
          role="group"
          aria-label={t("person")}
        >
          {fromPicker}
          <Button kind="two" size="s" mark="down" disabled>
            {t("to")}
          </Button>
        </div>
      ) : null}
      <div
        ref={refine}
        {...refineFocus}
        className="sr-filters"
        data-filter-row=""
        role="group"
        aria-label={t("facetRefine")}
      >
        {/* A restored sender stays visible and let go in people mode too. */}
        {more !== null && from?.items.some((it) => it.pressed) ? fromPicker : null}
        <FacetMenu
          word={t("facetPlace")}
          title={t("facetPlace")}
          selected={(name) => t("facetPlaceSelected", { name })}
          items={folder?.items ?? []}
          nameOf={nameOf}
          pick={model.pick}
          fallback={model.boxRef}
        />
        <Button
          kind="two"
          size="s"
          disabled={!files}
          pressed={files?.pressed}
          onPress={() => files && model.pick(files.pick)}
        >
          {t("facetAttachment")}
        </Button>
        {tags ? (
          <FacetMenu
            word={tagTitle}
            title={tagTitle}
            items={tags.items}
            nameOf={nameOf}
            pick={model.pick}
            fallback={model.boxRef}
          />
        ) : null}
        {more ?? (
          <>
            <Button kind="two" size="s" disabled>
              {t("facetUnread")}
            </Button>
            <Button kind="two" size="s" mark="down" disabled>
              {t("dateWord")}
            </Button>
          </>
        )}
      </div>
    </>
  );
}

function itemKey({ pick }: SearchFacetItem): string {
  if (pick.group === "refine") return "refine";
  if (pick.group === "folder" || pick.group === "tag") return pick.raw ?? pick.key;
  // What is left is the sender: its lowercased address holds the slot; the name form gets its own prefix so a label
  // can never take an address's slot.
  return pick.raw === null ? `name:${pick.key}` : `addr:${pick.raw.toLowerCase()}`;
}

function FacetMenu({
  word,
  title,
  items,
  nameOf,
  selected,
  pick,
  fallback,
  clearFocus,
}: {
  word: string;
  title: string;
  items: readonly SearchFacetItem[];
  nameOf: (it: SearchFacetItem) => string;
  selected?: (name: string) => string;
  pick: SearchListModel["pick"];
  /** The search field: a refresh that emptied the list leaves a disabled opener, which cannot take the keys back. */
  fallback: SearchListModel["boxRef"];
  /** Where focus goes when the set chip is cleared by keyboard and the people row then removes it. */
  clearFocus?: SearchListModel["boxRef"];
}) {
  const [openedWith, setOpenedWith] = useState<readonly string[] | null>(null);
  const locale = useLocale();
  const number = new Intl.NumberFormat(locale);
  const opener = useRef<HTMLButtonElement>(null);
  const set = items.find((it) => it.pressed);
  const available = items.length > 0 && !set;
  const open = available && openedWith !== null;
  // A refresh that emptied the list must not leave an open menu over nothing; the guard ends the reset next render.
  if (!available && openedWith !== null) setOpenedWith(null);
  // At the menu's cleanup: only an emptied list leaves the opener too disabled to take the keys back.
  const resolveReturn = () => {
    const at = opener.current;
    if (
      at &&
      at.disabled &&
      at.ownerDocument.activeElement === at.ownerDocument.body &&
      getComputedStyle(at).getPropertyValue("--oh-touch").trim() !== "1"
    )
      return fallback.current;
    return null;
  };
  if (set) {
    return (
      <Button
        kind="two"
        size="s"
        mark="x"
        pressed
        onPress={(event) => {
          // A keyboard clear lifts this chip and the people row removes it; hand the focus to the field first.
          if (
            clearFocus &&
            event.detail === 0 &&
            event.currentTarget === event.currentTarget.ownerDocument.activeElement
          ) {
            clearFocus.current?.focus({ preventScroll: true });
          }
          pick(set.pick);
        }}
      >
        {selected ? selected(nameOf(set)) : nameOf(set)}
      </Button>
    );
  }
  // Keep the positions from the opening press. Newly available paths follow those that were visible.
  // While closed the list resolves nothing: building the map would name every item on every render.
  const byKey = new Map(open ? items.map((item) => [itemKey(item), item] as const) : []);
  const ordered = (openedWith ?? []).flatMap((key) => {
    const item = byKey.get(key);
    byKey.delete(key);
    return item ? [item] : [];
  });
  ordered.push(...byKey.values());
  return (
    <>
      <Button
        ref={opener}
        kind="two"
        size="s"
        mark="down"
        opens="menu"
        expanded={open}
        disabled={items.length === 0}
        onPress={() => setOpenedWith(open ? null : items.map(itemKey))}
      >
        {word}
      </Button>
      <Menu
        open={open}
        onClose={() => setOpenedWith(null)}
        anchor={opener}
        resolveReturnFocus={resolveReturn}
        label={word}
        title={title}
        portal
        fit="beside"
      >
        {ordered.map((it) => (
          <MenuItem
            key={itemKey(it)}
            note={it.count === null ? undefined : number.format(it.count)}
            onPress={() => {
              setOpenedWith(null);
              pick(it.pick);
            }}
          >
            {nameOf(it)}
          </MenuItem>
        ))}
      </Menu>
    </>
  );
}

/**
 * The current order beside Results. The menu offers the applicable orders and checks the selected one.
 */
import { useRef } from "react";
import { SEARCH_SORTS, type SearchListModel } from "@ohmail/app-logic/search";
import { Menu, MenuItem, Slot } from "@ohmail/ui/base";
import { useText } from "../text/index.js";
import { useMenuPress } from "../place-list/use-menu-press.js";

const NO_WORDS_SORTS = ["relevance", "date_desc"] as const;

export function SearchSort({ model }: { model: SearchListModel }) {
  const t = useText("search");
  const { open, keyboard, close, toggle } = useMenuPress();
  const opener = useRef<HTMLButtonElement>(null);
  if (model.text === "" && !model.narrowed) return null;
  /* With no words the store answers in two orders only. */
  const sorts = model.text === "" ? NO_WORDS_SORTS : SEARCH_SORTS;
  return (
    <>
      <Slot
        ref={opener}
        expanded={open}
        label={t("sortedBy", { order: t(`sort_${model.sort}`) })}
        onPress={toggle}
      >
        {t(`sort_${model.sort}`)}
      </Slot>
      <Menu
        open={open}
        onClose={close}
        anchor={opener}
        right
        initialFocusOnTouch={keyboard}
        label={t("sortLabel")}
        title={t("sortLabel")}
      >
        {sorts.map((sort) => (
          <MenuItem
            key={sort}
            checked={sort === model.sort}
            onPress={() => {
              close();
              model.setSort(sort);
            }}
          >
            {t(`sort_${sort}`)}
          </MenuItem>
        ))}
      </Menu>
    </>
  );
}

import { SWIPE_TRAY_DX } from "@ohmail/app-logic/touch";
/**
 * A ROW'S SWIPE, for the kit's row: the verbs at its sides go to the list's layer, and the row gets back how far it
 * is drawn. Only the pulled row draws again. Where no list's layer stands above (a mouse, a list without one), the
 * answer is undefined and the row is the kit's row as it stands, with no slot of its own.
 */
import { createContext, useContext, useLayoutEffect, useSyncExternalStore } from "react";
import { useOpenLayer } from "@ohmail/ui/base";
import type { RowSwipe } from "@ohmail/ui/mail";
import type { RowSides, UseRowSwipe } from "./contract.js";
import type { ListTouchStore } from "./list-touch.js";

/** The list's layer, where a finger can swipe its rows; null under a mouse. */
export const ListTouchContext = createContext<ListTouchStore | null>(null);

const still = () => () => undefined;
const rest = () => 0;

export const useRowSwipe: UseRowSwipe = (id: string, sides: RowSides): RowSwipe | undefined => {
  const store = useContext(ListTouchContext);
  /* The latest verbs, every render: a verb's call closes over the row as it is drawn now. */
  useLayoutEffect(() => store?.sides(id, sides));
  const pulled = useSyncExternalStore(
    store ? store.subscribe : still,
    store ? () => store.pulledOf(id) : rest,
    rest,
  );
  const trayOpen = useSyncExternalStore(
    store ? store.subscribe : still,
    () => store?.trayOf(id) ?? false,
    () => false,
  );
  const hasTray = Boolean(sides.tray);
  useOpenLayer(trayOpen && hasTray, () => store?.showTray(null));
  /* The choices can vanish while the tray is open (the row left the tray during selection): clear it here, so no
     invisible layer stays counted and Back is not spent on it. Only this row's tray: trayOf(id) is this row's. */
  useLayoutEffect(() => {
    if (!hasTray && store?.trayOf(id)) store.showTray(null);
  }, [store, id, trayOpen, hasTray]);
  /* A row can change its target (the Ohbox keys the row by conversation, the swipe by openTarget.id) or leave
     entirely: the target it left keeps no tray, and never another row's. Only this row's, keyed by store and id. */
  useLayoutEffect(() => {
    const row = store;
    return () => {
      if (row?.trayOf(id)) row.showTray(null);
    };
  }, [store, id]);
  if (!store) return undefined;
  const { right, left } = sides;
  /* `pulled` is always a number: the row is drawn where the layer says, and never by a gesture of its own. */
  return {
    right,
    left,
    pulled,
    tray: sides.tray && {
      ...sides.tray,
      threshold: SWIPE_TRAY_DX,
      open: trayOpen,
      show: () => store.showTray(id),
      close: () => store.showTray(null),
    },
  };
};

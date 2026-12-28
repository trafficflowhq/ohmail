/**
 * A NOTICE'S MORE, open: the kit's dialog over the app with the notice's sentence, its line and its rows, a list, and
 * the way out. It follows the notice as it is said now, and a notice that leaves takes it with it. The frame draws it
 * once, beside the slot, whichever column the slot stands in.
 */
import { useSyncExternalStore } from "react";
import { Dialog } from "@ohmail/ui/base";
import type { NoticeStore } from "./notice-store.js";
import { useText, useTextPending } from "../text/index.js";

export function NoticeMore({ store }: { store: NoticeStore }) {
  const t = useText("frame");
  const pending = useTextPending();
  const more = useSyncExternalStore(store.subscribe, store.readMore, store.readMore);
  /* While the catalogue is on its way the details may have no title yet: like the slot, they wait. */
  if (more === null || (pending && more.title === "")) return null;
  return (
    <Dialog
      open
      onClose={store.closeMore}
      title={more.title}
      line={more.line}
      announceLine
      list="read"
      cancel={{ label: t("notice.moreClose") }}
      confirm={more.confirmLabel ? { label: more.confirmLabel, onPress: store.confirmMore } : undefined}
    >
      {more.rows.map((row, index) => (
        <p key={index} role="listitem" className="oh-text">
          {row}
        </p>
      ))}
    </Dialog>
  );
}

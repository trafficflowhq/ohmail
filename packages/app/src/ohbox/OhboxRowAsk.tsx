/**
 * WHAT A CURSOR ROW's KEY ASKS, where one column stands and no letter is over the list (`m` and `d`,
 * `@ohmail/app-logic/ohbox` cursor-verbs): the places to move its letter to, or whether to delete it, at the row.
 * Each answer runs the list's own path for that letter; Delete then holds its delete for the Undo window, as `⌫`
 * does. The same kit menus and words as the picked rows' questions (`OhboxMoveAsk`, `OhboxSelection`).
 */
import { useScreenerAcknowledgements } from "@ohmail/app-logic/consent";
import type { RowAsk } from "@ohmail/app-logic/ohbox";
import { MOVE_TARGETS } from "@ohmail/app-logic/press/actions";
import { EndDot, Menu, MenuItem, MenuRule } from "@ohmail/ui/base";
import { MovePickerFolders } from "@ohmail/ui/mail";
import { DialogChoices } from "../frame/DialogChoices.js";
import { useConversationMovePicker } from "../folder/move-into.js";
import { useText } from "../text/index.js";

const ICON = {
  ohbox: "ohbox",
  reads: "news",
  receipts: "receipts",
  screened: "out",
  spam: "spam",
} as const;

export function OhboxRowAsk({
  ask,
  row,
  onClose,
}: {
  ask: RowAsk | null;
  /** The cursor row's element, where the question stands. */
  row: (id: string) => Element | null;
  onClose: () => void;
}) {
  const t = useText("ohbox");
  const { remember } = useScreenerAcknowledgements();
  const places = useText("place");
  const anchor = ask === null ? undefined : (row(ask.letter.id) ?? undefined);
  /* A folder of the letter's mailbox takes the row's whole conversation, as a place does. */
  const folders = useConversationMovePicker(ask?.kind === "move" ? ask.letter.id : null, onClose);
  const answer = (run: () => void) => () => {
    onClose();
    run();
  };
  return (
    <>
      <Menu
        open={ask?.kind === "move"}
        onClose={onClose}
        anchor={anchor}
        anchored
        kind="card"
        label={t("moveLabel")}
        title={t("moveLabel")}
      >
        <DialogChoices label={t("moveLabel")}>
          {MOVE_TARGETS.filter((to) => to !== "ohbox").map((to) => (
            <MenuItem key={to} icon={ICON[to]} onPress={answer(() => ask?.act(`move:${to}`))}>
              {places(to)}
            </MenuItem>
          ))}
          {folders ? (
            <>
              <MenuRule />
              <MovePickerFolders find={folders.find} folders={folders.folders} onMove={folders.choose} />
            </>
          ) : null}
        </DialogChoices>
      </Menu>
      <Menu
        open={ask?.kind === "delete"}
        onClose={onClose}
        anchor={anchor}
        anchored
        kind="ask"
        label={t("deleteAsk")}
      >
        <h4 className="oh-text oh-menu-title">
          <EndDot kind="hot">{t("deleteAsk").slice(0, -1)}</EndDot>
        </h4>
        <MenuItem
          onPress={answer(() => {
            remember?.("moveToTrash");
            ask?.act("delete");
          })}
        >
          {t("deleteConfirm")}
        </MenuItem>
        <MenuItem onPress={onClose}>{t("moveCancel")}</MenuItem>
      </Menu>
    </>
  );
}

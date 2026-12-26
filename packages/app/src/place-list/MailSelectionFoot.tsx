import { useScreenerAcknowledgements } from "@ohmail/app-logic/consent";
import { useId, useState } from "react";
import type { TagDTO } from "@ohmail/wire";
import { MOVE_TARGETS, type BulkAction } from "@ohmail/app-logic/press/actions";
import type { ListVerbs } from "@ohmail/app-logic/place-list";
import { awaitsReplyCopy, useMirror } from "@ohmail/app-logic/reader";
import { EndDot, Menu, MenuItem } from "@ohmail/ui/base";
import type { PanelVerb } from "@ohmail/ui/mail";
import { useFrame } from "../frame/commands.js";
import { useTagsPreference } from "../tags/preference.js";
import { TagPicker } from "../tags/TagPicker.js";
import { useText } from "../text/index.js";
import { PickedFoot, SelectionStatus } from "./SelectionFoot.js";
import type { RowSelection } from "./use-row-selection.js";

interface MailSelectionProps {
  selection: RowSelection;
  verbs?: ListVerbs;
  done?: boolean;
  moveToFolder?: (anchor: HTMLElement) => void;
}

export function MailSelectionFoot({ verbs, ...props }: MailSelectionProps) {
  if (!verbs) return null;
  return (
    <>
      <SelectionStatus count={props.selection.pickedRows.length} />
      {props.selection.active ? <MailActions {...props} verbs={verbs} /> : null}
    </>
  );
}

function MailActions({ selection, verbs, done, moveToFolder }: MailSelectionProps & { verbs: ListVerbs }) {
  const { enabled: tagsEnabled } = useTagsPreference();
  const t = useText("ohbox");
  const reader = useText("reader");
  const places = useText("place");
  const { host } = useFrame();
  const moveId = useId();
  const [menu, setMenu] = useState<{ kind: "move" | "delete" | "tag"; anchor: HTMLElement } | null>(null);
  const acknowledgements = useScreenerAcknowledgements();
  const { ids } = selection;
  useMirror();
  const filingHint = ids.some((id) => awaitsReplyCopy(host.engine.store, id))
    ? reader("replyCopyWaiting")
    : undefined;
  const close = () => setMenu(null);
  const run = (action: BulkAction) => {
    close();
    if (verbs.bulkVerbs.run(action, ids)) selection.clear();
  };
  const action = (id: BulkAction, label: string, icon: PanelVerb["icon"]): PanelVerb => ({
    id,
    label,
    icon,
    onPress: () => run(id),
  });
  const ask = (kind: "move" | "tag" | "delete", label: string, icon: PanelVerb["icon"]): PanelVerb => ({
    id: kind,
    label,
    icon,
    onPress: (anchor) => setMenu({ kind, anchor }),
  });
  const items = [
    action("read", t("actionRead"), "read"),
    action("unread", t("pickedMarkUnseen"), "unread"),
    ...(done ? [action("done", t("actionDone"), "check")] : []),
    {
      ...ask("move", t("actionMove"), "move"),
      ...(moveToFolder ? { onPress: moveToFolder } : { dialog: { id: moveId, open: menu?.kind === "move" } }),
    },
    ...(tagsEnabled ? [ask("tag", t("actionTag"), "tags")] : []),
    {
      ...action("later", t("actionLater"), "later"),
      ...(filingHint ? { disabled: true, disabledHint: filingHint } : {}),
    },
    acknowledgements.has("moveToTrash")
      ? action("delete", t("actionDelete"), "trash")
      : ask("delete", t("actionDelete"), "trash"),
  ];
  const read = tagsEnabled && menu?.kind === "tag" ? host.engine.verbRead() : null;
  const tags = read?.list<TagDTO>("tag") ?? [];
  const assigned = tags
    .filter(({ id }) =>
      ids.every((messageId) => read?.get<{ labels: string[] }>("message", messageId)?.labels?.includes(id)),
    )
    .map(({ id }) => id);
  return (
    <PickedFoot selection={selection} verbs={items}>
      {filingHint ? (
        <div className="oh-text" role="status" title={filingHint}>
          {reader("replyCopySending")}
        </div>
      ) : null}
      <Menu
        id={moveId}
        open={menu?.kind === "move"}
        onClose={close}
        anchor={menu?.anchor}
        up
        kind="card"
        label={t("moveLabel")}
      >
        {MOVE_TARGETS.map((to) => (
          <MenuItem key={to} onPress={() => run(`move:${to}`)}>
            {places(to)}
          </MenuItem>
        ))}
      </Menu>
      {tagsEnabled && menu?.kind === "tag" ? (
        <TagPicker
          anchor={menu.anchor}
          tags={tags}
          assigned={assigned}
          onToggle={(id, add) => verbs.bulkToggleTag(ids, id, add)}
          onClose={close}
        />
      ) : null}
      <Menu
        open={menu?.kind === "delete"}
        onClose={close}
        anchor={menu?.anchor}
        up
        kind="ask"
        label={t("bulkDeleteAsk", { count: ids.length })}
      >
        <h4 className="oh-text oh-menu-title">
          <EndDot kind="hot">{t("bulkDeleteAsk", { count: ids.length }).slice(0, -1)}</EndDot>
        </h4>
        <MenuItem
          onPress={() => {
            acknowledgements.remember?.("moveToTrash");
            run("delete");
          }}
        >
          {t("deleteConfirm")}
        </MenuItem>
        <MenuItem onPress={close}>{t("moveCancel")}</MenuItem>
      </Menu>
    </PickedFoot>
  );
}

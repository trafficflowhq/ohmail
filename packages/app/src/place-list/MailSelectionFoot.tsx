/**
 * WHAT IS DONE WITH TICKED LETTERS, the same in every list of mail: how each verb is called and drawn, Forward for two
 * or more, what a reply on its way holds back, and the question before Trash. A place hands the verbs it has.
 */
import { useScreenerAcknowledgements } from "@ohmail/app-logic/consent";
import { useId, useRef, useState, type RefObject } from "react";
import type { TagDTO } from "@ohmail/wire";
import { MOVE_TARGETS, type BulkAction, type BulkActionOptions } from "@ohmail/app-logic/press/actions";
import type { ListVerbs } from "@ohmail/app-logic/place-list";
import { awaitsReplyCopy, useMirror } from "@ohmail/app-logic/reader";
import { EndDot, Menu, MenuItem, type IconName } from "@ohmail/ui/base";
import type { PanelVerb } from "@ohmail/ui/mail";
import { useFrame } from "../frame/commands.js";
import { useResurfaceTime } from "../frame/room.js";
import { ResurfaceMenu } from "../reader/actions/ResurfaceMenu.js";
import { useTagsPreference } from "../tags/preference.js";
import { TagPicker } from "../tags/TagPicker.js";
import { useText } from "../text/index.js";
import { SelectionActions, SelectionFoot, type Picked, type SelectionActionsProps } from "./SelectionFoot.js";
import { useForwardSelection } from "./use-forward-selection.js";
import type { RowSelection } from "./use-row-selection.js";

const VERBS = {
  later: ["actionLater", "later"],
  read: ["actionRead", "read"],
  unread: ["pickedMarkUnseen", "unread"],
  done: ["actionDone", "check"],
  aside: ["actionSetAside", "parked"],
  resurface: ["actionResurface", "resurface"],
  tag: ["actionTag", "tags"],
  move: ["actionMove", "move"],
  screen: ["bar.screen", "screener"],
  delete: ["actionDelete", "trash"],
} as const satisfies Record<string, readonly [string, IconName]>;

/** A verb over ticked letters, called and drawn as it is in every list. */
export function useMailVerb() {
  const t = useText("ohbox");
  return (
    id: keyof typeof VERBS,
    onPress?: PanelVerb["onPress"],
    more: Partial<PanelVerb> = {},
  ): PanelVerb => {
    const [word, icon] = VERBS[id];
    return { id, label: t(word), icon, onPress, ...more };
  };
}

type LettersActionsProps = Omit<SelectionActionsProps, "selection"> & {
  selection: Picked & Pick<RowSelection, "ids">;
  conversations?: () => readonly string[];
  pending?: boolean;
  /** Books the ticked letters: at an instant, or now for null. False: nothing was done. */
  resurface?: (when: string | null) => boolean;
};

/** When ticked letters come back: the reader's own chooser, over the very letters it was opened for. */
function useResurfaceAsk(
  { ids, count }: LettersActionsProps["selection"],
  resurface?: LettersActionsProps["resurface"],
) {
  const phone = useFrame().plan.device === "phone";
  const hour = useResurfaceTime();
  const [asked, setAsked] = useState<{ ids: readonly string[]; anchor: HTMLElement } | null>(null);
  /* Another letter ticked, let go or gone meanwhile: the question was about others, and is over. */
  const stands = asked?.ids.length === ids.length && asked.ids.every((id, at) => id === ids[at]);
  if (asked && !stands) setAsked(null);
  const chooser =
    resurface && asked && stands ? (
      <ResurfaceMenu
        phone={phone}
        open
        onClose={() => setAsked(null)}
        anchor={asked.anchor.querySelector('[role="toolbar"]') ?? asked.anchor}
        returnFocus={
          asked.anchor.querySelector<HTMLElement>("button[data-more]:not([hidden])") ?? asked.anchor
        }
        count={count}
        act={resurface}
        {...hour}
      />
    ) : null;
  return { open: (anchor: HTMLElement) => setAsked({ ids, anchor }), chooser };
}

/** The bar over ticked letters. `pending`: one of them is a reply whose copy is still on its way, and no pile takes it. */
export function LettersActions({
  selection,
  conversations,
  pending = false,
  resurface,
  verbs,
  children,
  ...bar
}: LettersActionsProps) {
  const reader = useText("reader");
  const forward = useForwardSelection(selection.ids, selection.clear, conversations);
  const ask = useResurfaceAsk(selection, resurface);
  const hint = reader("replyCopyWaiting");
  const held = verbs.map((verb) =>
    pending && (verb.id === "later" || verb.id === "aside")
      ? { ...verb, disabled: true, disabledHint: hint }
      : verb.id === "resurface"
        ? {
            ...verb,
            rank: 10,
            keyHint: "b",
            shortcut: "b",
            menuOpen: ask.chooser !== null,
            onPress: ask.open,
          }
        : verb,
  );
  return (
    <SelectionActions {...bar} selection={selection} verbs={forward ? [forward, ...held] : held}>
      {pending ? (
        <div className="oh-text" role="status" title={hint}>
          {reader("replyCopySending")}
        </div>
      ) : null}
      {ask.chooser}
      {children}
    </SelectionActions>
  );
}

/** The question before several letters go to Trash; the keys start on the answer that leaves them. */
export function DeleteAsk({
  count,
  open,
  anchor,
  phone,
  onClose,
  onYes,
}: {
  count: number;
  open: boolean;
  anchor: RefObject<HTMLElement | null> | HTMLElement | undefined;
  phone?: boolean;
  onClose: () => void;
  onYes: () => void;
}) {
  const t = useText("ohbox");
  const cancel = useRef<HTMLButtonElement>(null);
  const ask = t("bulkDeleteAsk", { count });
  return (
    <Menu
      portal={phone}
      avoidReport
      open={open}
      onClose={onClose}
      anchor={anchor}
      up
      kind="ask"
      initialFocus={cancel}
      label={ask}
    >
      <h4 className="oh-text oh-menu-title">
        <EndDot kind="hot">{ask.slice(0, -1)}</EndDot>
      </h4>
      <MenuItem onPress={onYes}>{t("deleteConfirm")}</MenuItem>
      <MenuItem ref={cancel} onPress={onClose}>
        {t("moveCancel")}
      </MenuItem>
    </Menu>
  );
}

interface MailSelectionProps {
  selection: RowSelection;
  verbs?: ListVerbs;
  done?: boolean;
  moveToFolder?: (anchor: HTMLElement) => void;
}

/** The foot of a list of mail beside the reader, and of a pile. */
export function MailSelectionFoot({ verbs, ...props }: MailSelectionProps) {
  if (!verbs) return null;
  return (
    <SelectionFoot selection={props.selection}>
      <MailActions {...props} verbs={verbs} />
    </SelectionFoot>
  );
}

function MailActions({ selection, verbs, done, moveToFolder }: MailSelectionProps & { verbs: ListVerbs }) {
  const { enabled: tagsEnabled } = useTagsPreference();
  const t = useText("ohbox");
  const places = useText("place");
  const { host } = useFrame();
  const verb = useMailVerb();
  const moveId = useId();
  const [menu, setMenu] = useState<{ kind: "move" | "delete" | "tag"; anchor: HTMLElement } | null>(null);
  const acknowledgements = useScreenerAcknowledgements();
  const { ids } = selection;
  useMirror();
  const close = () => setMenu(null);
  const run = (action: BulkAction, options?: BulkActionOptions) => () => {
    close();
    const done = verbs.bulkVerbs.run(action, ids, options);
    if (done) selection.clear();
    return done;
  };
  const ask = (kind: "move" | "tag" | "delete") => (anchor: HTMLElement) => setMenu({ kind, anchor });
  const items = [
    verb("read", run("read")),
    verb("unread", run("unread")),
    ...(done ? [verb("done", run("done"))] : []),
    moveToFolder
      ? verb("move", moveToFolder)
      : verb("move", ask("move"), { dialog: { id: moveId, open: menu?.kind === "move" } }),
    ...(tagsEnabled ? [verb("tag", ask("tag"))] : []),
    verb("later", run("later")),
    verb("resurface"),
    verb("delete", acknowledgements.has("moveToTrash") ? run("delete") : ask("delete")),
  ];
  const read = tagsEnabled && menu?.kind === "tag" ? host.engine.verbRead() : null;
  const tags = read?.list<TagDTO>("tag") ?? [];
  const assigned = tags
    .filter(({ id }) =>
      ids.every((messageId) => read?.get<{ labels: string[] }>("message", messageId)?.labels?.includes(id)),
    )
    .map(({ id }) => id);
  return (
    <LettersActions
      selection={selection}
      pending={ids.some((id) => awaitsReplyCopy(host.engine.store, id))}
      resurface={(resurfaceAt) => run("resurface", { resurfaceAt })()}
      verbs={items}
    >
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
          <MenuItem key={to} onPress={run(`move:${to}`)}>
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
      <DeleteAsk
        count={ids.length}
        open={menu?.kind === "delete"}
        onClose={close}
        anchor={menu?.anchor}
        onYes={() => {
          acknowledgements.remember?.("moveToTrash");
          run("delete")();
        }}
      />
    </LettersActions>
  );
}

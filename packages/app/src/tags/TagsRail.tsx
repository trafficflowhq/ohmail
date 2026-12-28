/**
 * THE RAIL'S TAGS GROUP, drawn by the Tags place for the frame's life: the line Tags, which shuts and opens what is
 * under it (kept on this device, shut until a person opens it), and under it every tag by name with its dot and how
 * many letters carry it. A tag opens its place. Shut, the line wears the current look while a tag's place is open.
 * It reads the ground alone (`useTagsRailLive`), never Tags' own model, which stands only with its columns.
 *
 * A LETTER DRAGGED FROM A LIST ONTO A TAG is tagged by the list's own verb (the frame's gesture, `useRailDrag`): each
 * tag's entry stands in a box that names its tag (`data-rail-tag-id`), where the gesture finds its target, and lights
 * where the drop would change something. The group files nothing itself.
 */
import { useState } from "react";
import { deleteTag, judgeTagName, renameTag, useTagsRailLive } from "@ohmail/app-logic/tags";
import { useRailDisclosure } from "../mail-state/account-display.js";
import { RailEntry, RailField } from "@ohmail/ui/mail";
import type { TagDTO } from "@ohmail/wire";
import { usePress } from "../frame/room.js";
import { useFrame } from "../frame/commands.js";
import { useRailDropState } from "../frame/rail-drag.js";
import { useText } from "../text/index.js";
import { Menu } from "@ohmail/ui/base";
import { wordsOver } from "@ohmail/app-logic/reader";
import { MailRowMenu, type MenuTarget } from "../place-list/MailRowMenu.js";
import { TagDelete, TagRename } from "./TagAsks.js";
import { tagHue } from "./colours.js";
import { useTagsPreference } from "./preference.js";
import "./tags.css";

export function TagsRail() {
  return useTagsPreference().enabled ? <EnabledTagsRail /> : null;
}

function EnabledTagsRail() {
  const t = useText("tags");
  const { route, commands } = useFrame();
  const { tags, mayCount } = useTagsRailLive();
  const allTags = tags.map(({ tag }) => tag);
  const [open, setOpen] = useRailDisclosure("tagsOpen");
  const rail = useText("rail");
  const [menu, setMenu] = useState<MenuTarget | null>(null);
  const [editing, setEditing] = useState(false);
  const at = route.place === "tags" ? route.sub : null;
  const toggle = () => {
    setOpen(!open);
    setEditing(false);
  };
  return (
    <>
      <RailEntry
        kind="fold"
        expanded={open}
        none={tags.length === 0 ? rail("tagEmpty") : undefined}
        current={!open && route.place === "tags"}
        currentMark={route.place === "tags" && at === null}
        onPress={toggle}
        onMenu={(at, anchor) => setMenu({ at, anchor })}
      >
        {t("title")}
      </RailEntry>
      {menu ? (
        <MailRowMenu
          target={menu}
          label={t("title")}
          onClose={() => setMenu(null)}
          items={[
            {
              label: open ? rail("tagClose") : rail("tagOpen"),
              icon: "tags",
              onPress: toggle,
            },
            {
              label: rail("tagNew"),
              icon: "plus",
              onPress: () => {
                setOpen(true);
                setEditing(true);
              },
            },
          ]}
        />
      ) : null}
      {open
        ? tags.map(({ tag, count }) => (
            <TagEntry
              key={tag.id}
              tag={tag}
              tags={allTags}
              count={count}
              mayCount={mayCount}
              current={at === tag.id}
              go={() => commands.go({ place: "tags", sub: tag.id }, { whole: true })}
            />
          ))
        : null}
      {open ? <NewTag tags={allTags} editing={editing} setEditing={setEditing} /> : null}
    </>
  );
}

function NewTag({
  tags,
  editing,
  setEditing,
}: {
  readonly tags: readonly TagDTO[];
  readonly editing: boolean;
  readonly setEditing: (editing: boolean) => void;
}) {
  const label = useText("rail")("tagNew");
  const t = useText("tag");
  const press = usePress();
  const [back, setBack] = useState(false);
  // An empty id excludes no existing tag: real ids are nonempty.
  const judge = (name: string) => judgeTagName(tags, "", name);
  const finish = (returnFocus: boolean) => {
    setBack(returnFocus);
    setEditing(false);
  };
  if (!editing)
    return (
      <RailEntry kind="sub" icon="plus" quiet autoFocus={back} onPress={() => setEditing(true)}>
        {label}
      </RailEntry>
    );
  return (
    <RailField
      label={label}
      placeholder={t("newPlaceholder")}
      hue={tagHue("moss")}
      maxLength={40}
      problem={(name) => {
        const candidate = judge(name);
        return candidate.kind === "taken" ? t("newTaken", { name: candidate.name }) : undefined;
      }}
      onCancel={() => finish(true)}
      onBlurCancel={() => finish(false)}
      onCommit={(name) => {
        const candidate = judge(name);
        if (candidate.kind !== "save") return;
        finish(true);
        void press.mutateAndReport(
          { kind: "tag_create", tagId: crypto.randomUUID(), name: candidate.name },
          t("toastCreated", { name: candidate.name }),
        );
      }}
    />
  );
}

/** One tag's entry, in the box a dragged letter finds it by. */
function TagEntry({
  tag,
  tags,
  count,
  mayCount,
  current,
  go,
}: {
  readonly tag: TagDTO;
  readonly tags: readonly TagDTO[];
  readonly count: number;
  readonly mayCount: boolean;
  readonly current: boolean;
  readonly go: () => void;
}) {
  const rail = useText("rail");
  const t = useText("tags");
  const ohbox = useText("ohbox");
  const screening = useText("screening");
  const session = useText("session");
  const tagText = useText("tag");
  const press = usePress();
  const [menu, setMenu] = useState<MenuTarget | null>(null);
  const [ask, setAsk] = useState<{ kind: "rename" | "delete"; target: MenuTarget } | null>(null);
  const cx = { press, tags, t: wordsOver({ ohbox, screening, session, tag: tagText }) };
  const drop = useRailDropState({ kind: "tag", tagId: tag.id });
  // No count is stated until the mail has caught up; the raw count still serves the delete ask.
  const showCount = mayCount && count > 0;
  return (
    <span className="tg-railtarget" data-rail-tag-id={tag.id}>
      <RailEntry
        kind="sub"
        drop={drop}
        hue={tagHue(tag.hue)}
        count={showCount ? String(count) : undefined}
        current={current}
        title={showCount ? rail("tagTitle", { name: tag.name, count }) : tag.name}
        onPress={go}
        onMenu={(at, anchor) => setMenu({ at, anchor })}
      >
        {tag.name}
      </RailEntry>
      {menu ? (
        <MailRowMenu
          target={menu}
          label={tag.name}
          onClose={() => setMenu(null)}
          items={[
            { label: ohbox("row.open"), icon: "tags", onPress: go },
            {
              label: t("menu.rename"),
              icon: "write",
              onPress: () => setAsk({ kind: "rename", target: menu }),
            },
            {
              label: t("menu.delete"),
              icon: "trash",
              onPress: () => setAsk({ kind: "delete", target: menu }),
            },
          ]}
        />
      ) : null}
      {ask?.kind === "rename" ? (
        <Menu
          open
          kind="ask"
          label={t("menu.rename")}
          anchor={ask.target.at}
          returnFocus={ask.target.anchor}
          onClose={() => setAsk(null)}
        >
          <TagRename
            tag={tag}
            close={() => setAsk(null)}
            model={{
              judge: (id, draft) => judgeTagName(tags, id, draft),
              rename: (id, name) => renameTag(cx, id, name),
            }}
          />
        </Menu>
      ) : null}
      {ask?.kind === "delete" ? (
        <TagDelete
          tag={tag}
          returnFocus={() => ask.target.anchor}
          close={() => setAsk(null)}
          model={{
            countOf: () => count,
            remove: (id) => deleteTag(cx, id),
          }}
        />
      ) : null}
    </span>
  );
}

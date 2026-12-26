"use client";

import { SettingLine, SettingsSheet } from "@ohmail/ui/mail";
import { usePlaceLiveArgs } from "../../frame/index.js";
import { TAG_COLOURS, tagHue, type TagsModel } from "../tags/index.js";
import type { PaneBodyProps } from "../contract.js";
import { inSheet } from "../PageFoot.js";
import { NewTag, TagSettingsList } from "../tags/TagsPane.js";
import { useTagsPreference } from "../../tags/preference.js";
import { useText } from "../../text/index.js";
import { wordsOver } from "@ohmail/app-logic/reader";
import { deleteTag, renameTag, useTagsRailLive } from "@ohmail/app-logic/tags";

export function BrowserTagsPane({ sheet }: Pick<PaneBodyProps, "sheet">) {
  const { enabled, setEnabled } = useTagsPreference();
  const t = useText("settingsTags");
  return inSheet(
    sheet,
    <SettingsSheet>
      <SettingLine
        label={t("useTags")}
        description={t("useTagsDescription")}
        toggle={{ on: enabled, onChange: setEnabled }}
      />
      {enabled ? <BrowserTagList /> : null}
    </SettingsSheet>,
    enabled ? <BrowserNewTag /> : null,
  );
}

const BrowserTagList = () => <TagSettingsList model={useTagsModel()} />;
const BrowserNewTag = () => <NewTag model={useTagsModel()} />;

function useTagsModel(): TagsModel {
  const { press } = usePlaceLiveArgs();
  const { tags } = useTagsRailLive();
  const tagWords = useText("tag");
  const cx = { press, t: wordsOver({ tag: tagWords }), tags: tags.map(({ tag }) => tag) };
  return {
    tags: tags.map(({ tag, count }) => ({
      id: tag.id,
      name: tag.name,
      colour: tag.hue,
      hue: tagHue(tag.hue),
      count,
    })),
    colours: TAG_COLOURS,
    newHue: tagHue("moss"),
    notOnServer: tagWords("notOnServer"),
    verbs: {
      create(name) {
        void press.mutateAndReport(
          { kind: "tag_create", tagId: crypto.randomUUID(), name },
          tagWords("toastCreated", { name }),
        );
      },
      rename: (id, name) => renameTag(cx, id, name),
      recolour(id, hue) {
        void press.mutateAndReport({ kind: "tag_recolor", tagId: id, hue }, null);
      },
      remove: (id) => deleteTag(cx, id),
    },
  };
}

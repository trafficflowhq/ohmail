import { useMailboxFacts } from "@ohmail/app-logic/mail-state";
import type { OhboxLive, OhboxLiveOwn } from "@ohmail/app-logic/ohbox";
import type { EngineMessage, TagEntity } from "@ohmail/wire";
import { useFrame } from "../frame/commands.js";
import { usePress } from "../frame/room.js";
import { TagPicker } from "../tags/TagPicker.js";
import { useText } from "../text/index.js";

export type TagAsk = {
  ids: string[];
  anchor: HTMLElement | null;
  point?: Parameters<OhboxLiveOwn["pickTags"]>[2];
};

export function OhboxTagPicker({
  ask,
  tags,
  toggle,
  onClose,
}: {
  ask: TagAsk;
  tags: readonly TagEntity[];
  toggle: OhboxLive["bulkToggleTag"];
  onClose: () => void;
}) {
  const { host } = useFrame();
  const t = useText("tag");
  const press = usePress();
  const mailboxes = useMailboxFacts();
  const read = host.engine.verbRead();
  const targets = ask.ids.map((id) => read?.get<EngineMessage>("message", id));
  const assigned = tags
    .filter(({ id }) => targets.every((message) => message?.labels?.includes(id)))
    .map(({ id }) => id);
  const target = targets.length === 1 ? targets[0] : undefined;
  const canCreate =
    target &&
    !mailboxes?.some(({ id, organizerRole }) => id === target.mailboxId && organizerRole === "reader");
  return (
    <TagPicker
      anchor={ask.anchor}
      point={ask.point}
      tags={tags}
      assigned={assigned}
      onToggle={(id, assigned) => toggle(ask.ids, id, assigned)}
      onCreate={
        canCreate
          ? (name) => {
              onClose();
              void press.mutateAndReport(
                {
                  kind: "tag_assign",
                  messageId: target.id,
                  tagId: crypto.randomUUID(),
                  assigned: true,
                  createName: name,
                },
                t("toastTagged", { name }),
              );
            }
          : undefined
      }
      onClose={onClose}
    />
  );
}

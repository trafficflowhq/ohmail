/**
 * DRAFTS' READING COLUMN. With nothing open it says what the list holds. A row that holds a send nobody could
 * confirm, open, stands its sentence and its two answers (Send again, It was sent) beside Discard. A reply under a
 * letter this device holds stands here under that letter, in the reader's column, and is written on there. Any other
 * open draft is the composer's, which its seat stands here.
 */
import { heldSentence, isHeld, useDraftsModel } from "@ohmail/app-logic/drafts";
import type { EngineDraft } from "@ohmail/wire";
import { useContext, useEffect, useRef, useState } from "react";
import { Menu, MenuItem } from "@ohmail/ui/base";
import { ActionPanel, BlankColumn, Message, ReadingHead, Sheet, type PanelVerb } from "@ohmail/ui/mail";
import { recipientsOf } from "./words.js";
import type { PaneProps } from "../frame/contract.js";
import { FrameContext } from "../frame/commands.js";
import { NONE } from "../host/index.js";
import { useText } from "../text/index.js";
import { useWritingIfMounted } from "../write/above.js";
import { HeldSendAnswers } from "../write/HeldSendAnswers.js";

export function DraftsReading(props: PaneProps) {
  const { route } = props;
  const model = useDraftsModel();
  const t = useText("drafts");
  const reader = useContext(FrameContext)?.api.host.features.reader ?? NONE;
  const open = route.open === null ? null : (model.drafts.find((d) => d.id === route.open) ?? null);
  const replyUnder =
    open !== null && !isHeld(model.door, open) && model.door.repliesHere(open)
      ? open.inReplyToMessageId
      : null;
  useOpenReply(replyUnder === null ? null : open, replyUnder, model.door.open);
  if (replyUnder !== null && reader !== NONE)
    return <reader.Reading {...props} route={{ ...route, open: replyUnder }} />;
  if (open !== null && isHeld(model.door, open)) {
    const subject = open.subject.trim() || t("noSubject");
    return (
      <Sheet
        kind="reading"
        label={subject}
        foot={
          <HeldSendAnswers
            draftId={open.id}
            onResolve={model.door.resolve}
            onSendAgain={() => model.door.sendAgain(open)}
          >
            {(again, sent) => (
              <HeldDraftActions
                key={open.id}
                note={t(heldSentence(open, model.now))}
                verbs={[
                  { ...again, kind: "ink", rank: 0 },
                  sent,
                  {
                    id: "discard",
                    label: t("discard"),
                    icon: "trash",
                    onPress: () => model.discard(open.id),
                  },
                ]}
              />
            )}
          </HeldSendAnswers>
        }
      >
        <ReadingHead subject={subject} people={[]} names={recipientsOf(open) || t("noRecipient")} />
        {open.body ? <Message head={null}>{open.body}</Message> : null}
      </Sheet>
    );
  }
  const count = model.drafts.length + model.scheduled.length;
  if (model.loading) return null;
  return count > 0 ? (
    <BlankColumn>{t("metaCount", { count })}</BlankColumn>
  ) : (
    <div className="oh-blankcolumn" data-blank-column="" />
  );
}

/**
 * The reply of the open row is opened once for each time its row is opened, a reload included; a reply the person
 * closed stays closed until the row is pressed again.
 */
function useOpenReply(
  draft: EngineDraft | null,
  letter: string | null,
  openRow: (draft: EngineDraft) => void,
): void {
  const replyTo = useWritingIfMounted()?.replyTo;
  const opened = useRef<string | null>(null);
  const id = draft?.id ?? null;
  useEffect(() => {
    if (id === null) {
      opened.current = null;
      return;
    }
    if (opened.current === id || draft === null) return;
    opened.current = id;
    if (replyTo === letter) return;
    /* After the change of place has settled: the composer closes a reply when the place it stood on is left. */
    queueMicrotask(() => openRow(draft));
  }, [id, draft, letter, replyTo, openRow]);
}

function HeldDraftActions({ note, verbs }: { note: string; verbs: readonly PanelVerb[] }) {
  const t = useText("drafts");
  const reader = useText("reader");
  const label = reader("verb.more");
  const anchor = useRef<HTMLElement>(null);
  const [more, setMore] = useState(false);
  const [folded, setFolded] = useState<readonly string[]>([]);
  return (
    <>
      <ActionPanel
        label={t("heldActs")}
        items={[{ note, keep: true }, ...verbs]}
        folded={folded}
        onFold={(ids) => {
          setFolded(ids);
          if (ids.length === 0) setMore(false);
        }}
        more={{
          label,
          behind: false,
          expanded: more,
          onPress: (at) => {
            anchor.current = at;
            setMore((open) => !open);
          },
        }}
      />
      <Menu open={more} onClose={() => setMore(false)} anchor={anchor} label={label} up right avoidReport>
        {verbs
          .filter(({ id }) => folded.includes(id))
          .map((verb) => (
            <MenuItem
              key={verb.id}
              icon={verb.icon}
              onPress={() => {
                setMore(false);
                if (anchor.current) verb.onPress?.(anchor.current);
              }}
            >
              {verb.label}
            </MenuItem>
          ))}
      </Menu>
    </>
  );
}

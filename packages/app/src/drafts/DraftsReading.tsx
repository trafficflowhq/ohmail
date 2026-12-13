/**
 * DRAFTS' READING COLUMN. With nothing open it says what the list holds. A row that holds a send nobody could
 * confirm, open, stands its sentence and its two answers (Send again, It was sent) beside Discard. A reply under a
 * letter this device holds stands here under that letter, in the reader's column, and is written on there. Any other
 * open draft is the composer's, which its seat stands here.
 */
import { heldSentence, isHeld, useDraftsModel, type DraftsDoor } from "@ohmail/app-logic/drafts";
import { useFiltering } from "@ohmail/app-logic/lists/quick-find";
import type { EngineDraft } from "@ohmail/wire";
import { useContext, useEffect, useRef, useState } from "react";
import { Menu, MenuItem } from "@ohmail/ui/base";
import { ActionPanel, BlankColumn, Message, ReadingHead, Sheet, type PanelVerb } from "@ohmail/ui/mail";
import { recipientsOf } from "./words.js";
import type { PaneProps } from "../frame/contract.js";
import { FrameContext } from "../frame/commands.js";
import { NONE } from "../host/index.js";
import { useText } from "../text/index.js";
import { HeldSendAnswers } from "../write/HeldSendAnswers.js";

export function DraftsReading(props: PaneProps) {
  const { route } = props;
  const model = useDraftsModel();
  const t = useText("drafts");
  const host = useContext(FrameContext)?.api.host;
  const reader = host?.features.reader ?? NONE;
  const scope = host?.session.scope;
  const open = route.open === null ? null : (model.drafts.find((d) => d.id === route.open) ?? null);
  const replyUnder =
    open !== null && !isHeld(model.door, open) && model.door.repliesHere(open)
      ? open.inReplyToMessageId
      : null;
  const lastReply = useRef<{
    row: string;
    letter: string;
    scope: typeof scope;
    engine: NonNullable<typeof host>["engine"];
  } | null>(null);
  if (replyUnder !== null && open !== null && host !== undefined) {
    lastReply.current = { row: open.id, letter: replyUnder, scope, engine: host.engine };
  } else if (
    open !== null ||
    lastReply.current?.row !== route.open ||
    lastReply.current?.scope !== scope ||
    lastReply.current?.engine !== host?.engine
  ) {
    lastReply.current = null;
  }
  const filtering = useFiltering("drafts");
  const hidden = filtering && open === null;
  useOpenReply(replyUnder === null ? null : open, model.door.open, hidden);
  // The draft can leave the list when its send queues or its first save takes a permanent id.
  const letter = hidden ? null : (lastReply.current?.letter ?? null);
  if (letter !== null && reader !== NONE)
    return <reader.Reading {...props} route={{ ...route, open: letter }} />;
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
function useOpenReply(draft: EngineDraft | null, openRow: DraftsDoor["open"], hidden: boolean): void {
  const opened = useRef<string | null>(null);
  const id = draft?.id ?? null;
  useEffect(() => {
    if (id === null) {
      if (!hidden) opened.current = null;
      return;
    }
    if (opened.current === id || draft === null) return;
    opened.current = id;
    /* After the change of place has settled: the composer closes a reply when the place it stood on is left. */
    queueMicrotask(() => {
      if (opened.current === id) openRow(draft);
    });
  }, [id, draft, openRow, hidden]);
}

function HeldDraftActions({ note, verbs }: { note: string; verbs: readonly PanelVerb[] }) {
  const t = useText("drafts");
  const reader = useText("reader");
  const label = reader("verb.more");
  const anchor = useRef<HTMLElement>(null);
  const [more, setMore] = useState(false);
  const [keyboard, setKeyboard] = useState(false);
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
          onPress: (at, event) => {
            anchor.current = at;
            setKeyboard(event.detail === 0);
            setMore((open) => !open);
          },
        }}
      />
      <Menu
        open={more}
        onClose={() => setMore(false)}
        anchor={anchor}
        initialFocusOnTouch={keyboard}
        label={label}
        up
        right
        avoidReport
      >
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

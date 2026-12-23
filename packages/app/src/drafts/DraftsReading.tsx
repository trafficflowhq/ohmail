/**
 * DRAFTS' READING COLUMN. With nothing open it says what the list holds. A scheduled letter, open, is read here with
 * the time it goes out: reading it changes nothing, and Edit and Cancel send are its two verbs. What becomes of it
 * while it is open (sent, or taken back on another device) is said in its place. A row that holds a send nobody could
 * confirm, open, stands its sentence and its two answers (Send again, It was sent) beside Discard. A reply under a
 * letter this device holds stands here under that letter, in the reader's column, and is written on there. Any other
 * open draft is the composer's, which its seat stands here.
 */
import {
  heldSentence,
  isHeld,
  useDraftsModel,
  type DraftsDoor,
  type ScheduledLetter,
} from "@ohmail/app-logic/drafts";
import { useFiltering } from "@ohmail/app-logic/lists/quick-find";
import type { EngineDraft } from "@ohmail/wire";
import { useContext, useEffect, useRef, useState } from "react";
import { Menu, MenuItem } from "@ohmail/ui/base";
import {
  ActionPanel,
  BlankColumn,
  FileTile,
  Files,
  Message,
  ReadingHead,
  ReadingLine,
  Sheet,
  type PanelVerb,
} from "@ohmail/ui/mail";
import { notSentNote, recipientsOf } from "./words.js";
import type { PaneProps } from "../frame/contract.js";
import { FrameContext } from "../frame/commands.js";
import { useSignal } from "../frame/feeds.js";
import { NONE, type HostContract } from "../host/index.js";
import { letterBody as LetterBody } from "../reader/body/index.js";
import { useText } from "../text/index.js";
import { HeldSendAnswers } from "../write/HeldSendAnswers.js";
import { kindOf } from "../write/files/kind.js";

/** On a phone the letter covers the list: the way back to it. */
type ReadingBack = { word: string; label: string; onPress: () => void } | undefined;

export function DraftsReading(props: PaneProps) {
  const { plan, route } = props;
  const model = useDraftsModel();
  const t = useText("drafts");
  const frame = useContext(FrameContext)?.api;
  const host = frame?.host;
  const back: ReadingBack =
    plan.device === "phone" && route.open !== null
      ? { word: t("title"), label: t("title"), onPress: () => frame?.commands.open(null) }
      : undefined;
  const reader = host?.features.reader ?? NONE;
  const scope = host?.session.scope;
  const scheduled = useScheduledLetter(model.door, route.open);
  const open =
    route.open === null || scheduled.letter !== null
      ? null
      : (model.drafts.find((d) => d.id === route.open) ?? null);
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
  if (scheduled.letter !== null)
    return (
      <Scheduled
        key={route.open}
        letter={scheduled.letter}
        opening={scheduled.opening}
        back={back}
        host={host}
      />
    );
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
        back={back}
        foot={
          <HeldSendAnswers
            draftId={open.id}
            onResolve={model.door.resolve}
            onSendAgain={() => model.door.sendAgain(open)}
          >
            {(again, sent) => (
              <DraftActions
                key={open.id}
                label={t("heldActs")}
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

/** The letter opened as a scheduled one, for as long as it is open: its row may go or change under the reader. */
function useScheduledLetter(door: DraftsDoor, open: string | null) {
  const read = useRef<EngineDraft | null>(null);
  const [edited, setEdited] = useState<string | null>(null);
  const letter = open === null ? null : (door.scheduled?.(open) ?? null);
  if (letter?.stand === "scheduled") read.current = letter.row;
  else if (read.current?.id !== open) read.current = null;
  // Opened in the editor from here, which has it now, until it is scheduled again.
  const gone = letter?.stand === "draft" && edited === open;
  if (letter?.stand === "scheduled" && edited === open) setEdited(null);
  return {
    // A sent row comes without its words: those being read stay.
    letter:
      read.current === null || gone || letter === null
        ? null
        : letter.stand === "sent"
          ? { ...letter, row: read.current }
          : letter,
    opening: () => setEdited(open),
  };
}

const STAND_NOTES = {
  asking: "scheduledCancelling",
  cancelling: "scheduleCancelQueued",
  draft: "scheduledNowDraft",
  sending: "scheduledGoing",
  sent: "scheduledGone",
} as const;

function Scheduled({
  letter: { row, stand },
  opening,
  back,
  host,
}: {
  letter: ScheduledLetter;
  opening: () => void;
  back: ReadingBack;
  host: HostContract | undefined;
}) {
  const t = useText("drafts");
  const { door, appointment } = useDraftsModel();
  const subject = row.subject.trim() || t("noSubject");
  const names = [
    ...(row.forwardSources ?? []).map(({ filename }) => filename),
    ...(row.sendFiles ? (row.attachmentNames ?? []) : []),
  ];
  // An older server says how many files there are and not their names.
  const count =
    row.sendFiles && names.length === 0 ? ` ${t("scheduledFiles", { count: row.sendFiles })}` : "";
  const note =
    stand === "scheduled"
      ? t("scheduledWhen", { when: row.sendAt ? appointment(row.sendAt) : "" }) + count
      : stand === "draft" && row.sendError
        ? notSentNote(t, row.sendError)
        : t(STAND_NOTES[stand]);
  const edit: PanelVerb = {
    id: "edit",
    label: t("scheduledEdit"),
    icon: "write",
    kind: "ink",
    rank: 0,
    onPress: () => {
      if (stand !== "draft") {
        door.editScheduled(row, opening);
        return;
      }
      opening();
      door.open(row);
    },
  };
  const cancel: PanelVerb = {
    id: "cancel",
    label: t("scheduledCancel"),
    icon: "clock",
    onPress: () => door.cancelSchedule(row.id),
  };
  const verbs = stand === "scheduled" ? [edit, cancel] : stand === "draft" ? [edit] : [];
  return (
    <Sheet
      kind="reading"
      label={subject}
      back={back}
      foot={verbs.length > 0 ? <DraftActions label={t("scheduledActs")} verbs={verbs} /> : undefined}
    >
      <ReadingHead
        subject={subject}
        lines={
          <>
            <div role="status">
              <ReadingLine sign="clock" person={{ label: note }} />
            </div>
            {/* Everybody it goes to: these fold, where a conversation's names end at the column's edge. */}
            <ReadingLine person={{ label: recipientsOf(row) || t("noRecipient") }} />
          </>
        }
      />
      <Message
        head={null}
        files={
          names.length > 0 ? (
            <Files>
              {names.map((name, at) => (
                <FileTile key={`${at}:${name}`} kind={kindOf(name)} name={name} />
              ))}
            </Files>
          ) : undefined
        }
      >
        {row.html && host ? <FormattedText row={row} host={host} /> : (row.body ?? t("bodyUnavailable"))}
      </Message>
    </Sheet>
  );
}

const NOTHING = (): void => undefined;

function FormattedText({ row, host }: { row: EngineDraft; host: HostContract }) {
  const { scheme } = useSignal(host.device.appearance);
  return (
    <LetterBody
      messageId={`scheduled:${row.id}`}
      text={row.body ?? ""}
      html={row.html ?? null}
      subject={row.subject}
      scheme={scheme}
      owner={null}
      remoteLoaded={false}
      imageProxy={null}
      loadTrackingPixels={false}
      onNotice={NOTHING}
      onControls={NOTHING}
    />
  );
}

function DraftActions({
  label: name,
  note,
  verbs,
}: {
  label: string;
  note?: string;
  verbs: readonly PanelVerb[];
}) {
  const reader = useText("reader");
  const label = reader("verb.more");
  const anchor = useRef<HTMLElement>(null);
  const [more, setMore] = useState(false);
  const [keyboard, setKeyboard] = useState(false);
  const [folded, setFolded] = useState<readonly string[]>([]);
  return (
    <>
      <ActionPanel
        label={name}
        items={note === undefined ? verbs : [{ note, keep: true }, ...verbs]}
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

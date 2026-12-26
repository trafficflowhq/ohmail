/**
 * WHO THE LETTER GOES FROM, in the people's first line: a word to choose by when there is a choice (the sendable
 * mailboxes alone; the value is a mailbox id, never an address), the address as plain words when there is one,
 * and nothing when no mailbox can be named (a From line is a claim). Said in place: a sender switched to match the
 * recipient's domain, and a draft's own mailbox that cannot send, with the one it goes from instead.
 */
import type { Writing } from "../ports.js";
import { useContext, useId, useRef, useState } from "react";
import { Menu, MenuItem, Slot } from "@ohmail/ui/base";
import type { RecipientsProps } from "@ohmail/ui/mail";
import { MailStateContext } from "@ohmail/app-logic/mail-state";
import { displayAddress } from "@ohmail/app-logic/text/idn";
import { useText } from "../../text/index.js";
import { useWriteBeside } from "../above.js";
import type { WriteFrom } from "../ports.js";

export function useFromLine(
  from: WriteFrom,
  locked: boolean,
  onPick: (mailboxId: string) => void,
): RecipientsProps["from"] {
  const t = useText("write");
  const stateId = useId();
  const matchedId = useId();
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement | null>(null);
  const roster = useContext(MailStateContext)?.mailboxes;
  const names = useWriteBeside().senderNames;
  /* The one name a send states too (`SenderNames.shown`); the roster's own where nothing holds the question. */
  const tag =
    (from.mailboxId === null ? undefined : names?.shown(from.mailboxId)) ??
    roster?.find((mailbox) => mailbox.id === from.mailboxId)?.displayName?.trim();
  if (from.address === null) return undefined;
  const state =
    from.substituted && from.substitutedFrom !== null
      ? t("from.substituted", { was: displayAddress(from.substitutedFrom) })
      : undefined;
  const matched = from.domainMatched ? { label: t("from.matched"), id: matchedId } : undefined;
  const describedBy =
    [matched?.id, state === undefined ? undefined : stateId].filter(Boolean).join(" ") || undefined;
  const shown = displayAddress(from.address);
  const value =
    from.choices.length > 1 ? (
      <>
        <Slot
          ref={anchor}
          label={t("from.choose", { address: shown })}
          expanded={open}
          describedBy={describedBy}
          onPress={locked ? undefined : () => setOpen(true)}
        >
          {shown}
        </Slot>
        <Menu
          open={open}
          portal
          fit="beside"
          onClose={() => setOpen(false)}
          anchor={anchor}
          label={t("from.label")}
          title={t("from.label")}
        >
          {from.choices.map((o) => (
            <MenuItem
              key={o.id}
              checked={o.id === from.mailboxId}
              note={roster?.find((mailbox) => mailbox.id === o.id)?.displayName?.trim() || undefined}
              onPress={() => {
                setOpen(false);
                if (o.id !== from.mailboxId) onPick(o.id);
              }}
            >
              {displayAddress(o.address)}
            </MenuItem>
          ))}
        </Menu>
      </>
    ) : (
      shown
    );
  return {
    label: t("from.label"),
    value,
    tag,
    tags: matched ? [matched] : undefined,
    ...(state !== undefined ? { state, stateId } : {}),
  };
}

export function useComposeFromLine(writing: Writing, locked: boolean) {
  return useFromLine(writing.composeFrom, locked, (fromMailboxId) =>
    writing.onComposeFields({ ...writing.compose, fromMailboxId }),
  );
}

/** Is the letter on screen one that was begun here, new and empty of any draft? Decided once for each letter. */
function useBegunHere(w: Writing): boolean {
  const letter = w.composeEpochNow?.() ?? 0;
  const began = useRef<{ letter: number; here: boolean } | null>(null);
  if (began.current === null || began.current.letter !== letter)
    began.current = { letter, here: w.composeStored !== true };
  /* What the last session left is read after the first draw. */
  if (w.composeResumed) began.current.here = false;
  const ofAnother = Boolean(w.compose.forwardOf || w.composeForwardSelection || w.composeHistoryTarget);
  return began.current.here && !ofAnother;
}

/**
 * "SEND AS …?", ONCE FOR A MAILBOX THAT SENDS WITHOUT A NAME: on a letter begun here, for the mailbox it goes from now.
 * Only its two buttons answer. Send waits while either answer is on its way to the account (`holds`), and for nothing else.
 */
export function useSenderQuestion(
  w: Writing,
  locked: boolean,
): Pick<RecipientsProps, "ask" | "askSaid"> & { readonly holds: boolean } {
  const t = useText("write");
  const names = useWriteBeside().senderNames;
  const begunHere = useBegunHere(w);
  /** The mailbox this letter asked about last: what was decided is said to the person who was asked, once. */
  const askedAbout = useRef<string | null>(null);
  const { mailboxId, address } = w.composeFrom;
  if (names === undefined || mailboxId === null || address === null) return { holds: false };
  const offered = names.offer(mailboxId);
  const saving = names.saving(mailboxId);
  const holds = saving !== undefined;
  if (offered !== null && begunHere && (!locked || holds)) {
    askedAbout.current = mailboxId;
    return {
      ask: {
        question: t("sendAs.question", { name: offered }),
        use: {
          label: t("sendAs.use"),
          onPress: () => names.answer(mailboxId, true),
          busy: holds,
        },
        leave: {
          label: t("sendAs.leave"),
          onPress: () => names.answer(mailboxId, false),
          busy: holds,
        },
        ...(names.failed(mailboxId) ? { refusal: t("sendAs.failed") } : {}),
      },
      holds,
    };
  }
  /* Once answered here: the name on the letter as it stands, which another device may have changed since. */
  const name = names.shown(mailboxId);
  if (names.decided(mailboxId) === undefined || askedAbout.current !== mailboxId || name === undefined)
    return { holds };
  const shown = displayAddress(address);
  return { askSaid: `${t("from.label")}: ${name === null ? shown : `${name}, ${shown}`}`, holds };
}

export function withStamp(
  from: RecipientsProps["from"],
  label?: string,
  hint?: string,
): RecipientsProps["from"] {
  return from && { ...from, stamp: { label, hint } };
}

export function composeStamp(
  going: boolean,
  drafting: boolean,
  w: Writing,
  t: ReturnType<typeof useText>,
  tc: ReturnType<typeof useText>,
): string | undefined {
  if (going) return tc("sending");
  if (drafting) return t("draft.running");
  return w.composeElsewhere === null && w.composeLocked === null ? t("draft.draft") : undefined;
}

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
  const tag = roster?.find((mailbox) => mailbox.id === from.mailboxId)?.displayName?.trim();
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

/**
 * THE OPEN REPLY, AS THE SCREEN READS IT: planned with the helpers the composer's send builds it with
 * (`replyEnvelopePlan`, `forwardSend`, `resolveReplyFrom`), so the fold, the lines, the From line and Send's gate are
 * one derivation with the wire.
 */
import type { EmailAddress, EngineMessage } from "@ohmail/wire";
import { forwardSubject, replySubject, type FromOption, type OhmailEngine } from "@ohmail/client-engine";
import type { MailSend } from "./compose.js";
import { inlineForwardKey, sendRefusal, sendStateFor } from "./mail-send.js";
import {
  answeredBefore,
  foldAddress,
  formatRecipientChips,
  mailboxAddressOf,
  replyEnvelopeOnWire,
  replyEnvelopePlan,
  resolveReplyFrom,
  type LetterPeople,
} from "./compose-from.js";
import { forwardEnvelopePlan, forwardSend } from "./forward-send.js";
import type { ShellCompose } from "./shell-compose.js";

export interface ReplyContext {
  readonly engine: OhmailEngine;
  readonly replyTo: string | null;
  /** The account's sendable addresses (the mailbox facts' options); empty while they cannot be seen. */
  readonly options: readonly FromOption[];
}

/** The open reply, planned; null when none is open or its letter is not in the mirror. */
export function replyOf(compose: ShellCompose, ctx: ReplyContext) {
  if (ctx.replyTo === null) return null;
  const mode = compose.replyMode;
  const message =
    compose.inlineOriginal(ctx.replyTo) ??
    (mode === "forward" ? ctx.engine.verbRead().get<EngineMessage>("message", ctx.replyTo) : undefined);
  if (!message) return null;
  // The addresses the draft and the send go by, so the head names whom they reach.
  const own = compose.ownAddresses;
  const from = resolveReplyFrom(ctx.options, message.mailboxId, compose.replyFromId);
  const files = compose.replyAttachments;
  const withFiles = files.length > 0 ? { attachments: [...files] } : {};
  const body = compose.replyBody.text;
  const send = compose.replySendState(mode === "forward" ? inlineForwardKey(message.id) : message.id);
  /* What the reply draws is the lane's state as it applies to THIS reply (`sendStateFor`): a send nobody could confirm
     warns over the reply it belongs to alone. Its refusal reads the lane's state as it stands, the send's own rule. */
  const base = {
    messageId: message.id,
    focusOnOpen: compose.replyFocusOnOpen,
    from: { ...from, domainMatched: false },
    saveRefused: compose.replySaveRefused,
    // Files picked on another device, whose bytes are not here: a reply's and a forward's alike.
    ...(compose.missingReplyFiles?.length
      ? { missingFiles: { names: compose.missingReplyFiles, remove: compose.removeMissingReplyFiles } }
      : {}),
  };
  if (mode === "forward") {
    const plan = forwardEnvelopePlan(compose.replyEnvelope, own);
    const wire = compose.replyForwardFiles?.plan.wire;
    const would = forwardSend(message, {
      body,
      mailboxId: from.mailboxId ?? message.mailboxId,
      ...withFiles,
      plan,
      ...(wire !== undefined ? { forwardParts: wire } : {}),
    });
    return {
      ...base,
      mode,
      audience: "forward" as const,
      seed: { to: "", cc: "", bcc: "" },
      invalid: plan.invalid,
      subject: { value: forwardSubject(message.subject), editable: false },
      send: sendStateFor(send, would),
      refusal: sendRefusal(send, would),
      held: null,
    };
  }
  /* The mailbox the letter lies in stands in for the account's addresses while they have not answered — the same
     window the answer's own reading covers. */
  const mailboxAddress = mailboxAddressOf(ctx.engine.read(), message.mailboxId);
  const answered = compose.replyAll ? answeredBefore(ctx.engine.read(), message, own, mailboxAddress) : null;
  const plan =
    compose.replyPlan ??
    replyEnvelopePlan(message, own, compose.replyAll, compose.replyEnvelope, answered, mailboxAddress);
  const to = plan.to ?? [message.from];
  const cc = plan.cc ?? [];
  /* Who the parent proposes right now — the plan for this mode with nobody's edit in it — is the only audience a
     folded head shows by name alone: a saved entry whose address is not among them wears the address beside the
     name, so a name the author and an outside Reply-To share cannot stand for two people at once. */
  const proposal = replyEnvelopePlan(message, own, compose.replyAll, null, answered, mailboxAddress);
  const proposed = new Set(
    [...(proposal.to ?? [message.from]), ...(proposal.cc ?? [])].map((p) => foldAddress(p.address)),
  );
  const told = personOf(proposed, message, answered);
  const would: MailSend = {
    kind: "mail_send",
    inReplyTo: message.id,
    body,
    ...withFiles,
    ...replyEnvelopeOnWire(plan),
  };
  return {
    ...base,
    mode,
    audience: { to: to.map(told), cc: cc.map(told) },
    ...(message.replyToUnclear &&
    compose.replyEnvelope === null &&
    to.some((p) => p.address.toLowerCase() === message.from.address.toLowerCase())
      ? { insteadOfAsked: told(message.from) }
      : {}),
    seed: { to: formatRecipientChips(to), cc: formatRecipientChips(cc), bcc: "" },
    invalid: plan.invalid,
    subject: { value: compose.replySubjectEdit ?? replySubject(message.subject), editable: true },
    send: sendStateFor(send, would),
    refusal: sendRefusal(send, would),
    held: compose.heldReplyRow(message.id),
  };
}

/**
 * Whoever a letter asks to answer instead of its sender is told by the address too, wherever else the letter names
 * them: every line of it is the sender's to write, and the name can be that of somebody the person knows. So is a
 * saved entry the parent no longer proposes: the folded head names a person alone only while the proposal carries
 * their address, and a name worn by the author and by an outside Reply-To alike must not stand for two people.
 */
const personOf = (proposed: ReadonlySet<string>, ...letters: readonly (LetterPeople | null)[]) => {
  const elsewhere = new Set(
    letters.flatMap((letter) =>
      letter === null
        ? []
        : [...(letter.replyTo ?? []), ...(letter.authors ?? [])]
            .map((p) => p.address.toLowerCase())
            .filter((address) => address !== letter.from.address.toLowerCase()),
    ),
  );
  return (p: EmailAddress) => ({
    name: p.name?.replace(DIRECTION_MARKS, "").trim() || null,
    address: p.address,
    ...(elsewhere.has(p.address.toLowerCase()) || !proposed.has(foldAddress(p.address))
      ? { elsewhere: true as const }
      : {}),
  });
};

/** What turns letters round on screen: in a name it would reach the address beside it. */
const DIRECTION_MARKS = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu;

import type {
  EmailAddress,
  EngineDraft,
  EngineMessage,
  EngineMutation,
  Folder,
  FolderEntity,
  MessageStateDTO,
  RuleEntity as RuleDTO,
  ScreenerSenderDTO,
  ScreenerWaitingDTO,
  TagEntity as TagDTO,
  WaterlineMeta,
} from "@ohmail/wire";
import { canonicalDestination } from "@trafficflow/core/folder-name";
import { isOrganizedFolder } from "@trafficflow/core/destinations";
import { replySubject } from "@trafficflow/core/reply-subject";
import { heldMovesOnPress, isRelayShare } from "@trafficflow/core/sender-headers";
import { outrankCoveringDomains } from "./address-rank.js";
import { heldCheckOf } from "./held-check.js";
import { domainOfAddress } from "./consent-cutline.js";
import { ownRuleAddresses, ruleKeyOf, twinWinner } from "./rule-twins.js";
import { ruleMatchKey } from "@trafficflow/core/rule-order";
import { isOwnSent, lineHoldsAbove, messageIdKey, rulesList, screenerWaitingOf, senderKey } from "./selectors.js";
import type { EntityReader } from "./store.js";
import { storeInstantOf } from "./store-pages.js";
import {
  FOLDER_OF_VIEW,
  SCREENER_WAITING_TYPE,
  waterlineIdOf,
} from "./types.js";

/** Explicit recipients across the three envelope fields. */
export function hasSendRecipients({
  to,
  cc,
  bcc,
}: {
  to?: readonly EmailAddress[] | null;
  cc?: readonly EmailAddress[] | null;
  bcc?: readonly EmailAddress[] | null;
}): boolean {
  return (to?.length ?? 0) + (cc?.length ?? 0) + (bcc?.length ?? 0) > 0;
}

/**
 * The reply subject for a parent subject — `Re: ` exactly once. Defined in
 * `@trafficflow/core/reply-subject`, re-exported here because this module's
 * consumers have always imported it from this file. It moved because the
 * away responder also composes replies and runs in `packages/services`,
 * which may not import the browser engine; two copies of "`Re: ` exactly
 * once" is how `Re: RE: Re:` ships on the one reply no human reads before
 * it leaves. The subpath is a dependency-free source leaf.
 */
export { replySubject };

/**
 * A letter for later names its files to the server with its words: a time that passes before it is planned leaves a
 * draft, and another device must know that files belong to it. The originals it forwards stand first; `forwardSources`
 * names those.
 */
export const plannedNames = (m: Extract<EngineMutation, { kind: "mail_send" }>): { attachmentNames?: string[] } =>
  m.sendAt && m.attachments?.length
    ? { attachmentNames: m.attachmentNames ?? m.attachments.slice(m.forwardSources?.length ?? 0).map(({ filename }) => filename) } : {};

/**
 * The forward subject — `Fwd: ` exactly once. The client owns this:
 * `SendService` sends the draft row's subject verbatim and adds no prefix,
 * so without it a forward would leave under the original's bare subject.
 * The subject is the one part of a forward the compose form is authoritative
 * for, because it is the one part the user may edit. Same shape as
 * {@link replySubject}: case-insensitive so an Outlook chain does not
 * accumulate `Fwd: FW: FWD:`, only the leading run collapsed; `Fw:` and
 * `Fwd:` both normalise to the one form this app writes.
 */
export function forwardSubject(originalSubject: string): string {
  const bare = originalSubject.replace(/^(?:\s*fwd?\s*:\s*)+/i, "").trim();
  return bare ? `Fwd: ${bare}` : "Fwd:";
}

/**
 * ONE SPELLING FOR A MESSAGE-ID. Defined in `selectors.ts` now — `threadOf`'s twin collapse
 * consumes it and this file imports from that one, so the definition moved to the end the
 * dependency arrow already pointed at. Re-exported here because the engine and the tests have
 * always imported it from this module.
 */
export { messageIdKey } from "./selectors.js";

/**
 * THE MIRROR'S OWN RECORD ID for a message's triage state — the id every `message_state` effect must land on. The
 * live server keys this entity by the `message_states` ROW's uuid (`TriageService.setState` emits `entityId:
 * row.id`), so a mirror that has drained even once holds the settled record under an id no mutation knows a priori.
 * An effect written at the MESSAGE id then stands BESIDE the settled record instead of replacing it: a parked message
 * counted in two piles at once, and a `state:"none"` tombstone that deletes nothing — the un-park invisible until the
 * drain, and the rail badge inflated against the pile it renders beside (TRI-F5, measured 6-vs-1 on a live account).
 * Resolving to the record the mirror actually holds makes the optimistic delta retire the settled state through the
 * transition.
 */

/**
 * When no record exists yet, the message id is the honest fallback — and exactly the key the demo's fixtures use, so
 * the FixturesAdapter's authoritative replay is unchanged.
 */
function stateRecordIdOf(reader: EntityReader, messageId: string): string {
  for (const { id, entity } of reader.entries<MessageStateDTO>("message_state")) {
    if ((entity?.messageId ?? id) === messageId) return id;
  }
  return messageId;
}

/**
 * The optimistic Sent copy of a CONFIRMED send — built on `{status:"sent"}`, never before it. A confirmed `mail_send`
 * is the mailbox's own word that the message left and was appended to Sent under `providerMessageId`; this turns that
 * fact into a provisional row so the reply appears in its conversation in under a second, minutes ahead of the
 * worker's Sent-folder watch ingesting the real one. Unlike `effectsOf`'s `sending` draft this is NOT a mutate-time
 * effect — `dispatch` calls it only after the server confirmed — so it never asserts a delivery the server has not
 * owned.
 */

/**
 * Two load-bearing fields: `messageIdHeader = providerMessageId`, the exact header the real Sent copy will carry,
 * which is how the engine reconciles and drops the overlay when the drain delivers the row; and `folder: "Sent"`
 * (cast — Sent is not one of the six `Destination` folders, exactly as the server files an ingested Sent twin) beside
 * `local: true`. Returns `null` with no mailbox to attribute it to — the same refusal `effectsOf`'s `mail_send` makes
 * — so a send that could not resolve a mailbox produces no overlay rather than a headless row.
 */

/**
 * Where it surfaces, corrected: this used to say the copy "matches no pile view and reaches the surface only through
 * its conversation". No longer true — `ohboxView`'s own-sent union files the account's own sent mail into the Ohbox,
 * and `isOwnSent` asks whether the row's folder is the mailbox's Sent folder, which `folder: "Sent"` satisfies. So
 * the copy appears in the Ohbox, filed with its conversation (New while something in it is unread, else Earlier),
 * from confirmation until the real row replaces it. That is right and needs no gate: a just-sent message belongs in
 * the sender's own history, and the `messageIdHeader` reconcile means the two are never in the list together. Any
 * surface reading the mirror can see a provisional row — `local` is the flag to test, never the folder.
 */
export function sentOverlayMessage(
  reader: EntityReader,
  m: Extract<EngineMutation, { kind: "mail_send" }>,
  providerMessageId: string,
  ctx: EffectContext,
): EngineMessage | null {
  const parent = m.inReplyTo === null ? null : reader.get<EngineMessage>("message", m.inReplyTo);
  const mailboxId = m.mailboxId ?? parent?.mailboxId;
  if (!mailboxId) return null;

  const iso = ctx.now().toISOString();
  const to = m.to ?? (parent ? [parent.from] : []);
  const subject = m.subject ?? (parent ? replySubject(parent.subject) : "");
  // Parent thread for a reply, the original's for a forward (`enrich` froze it on `m.threadId`);
  // a compose starts none — the same rule `effectsOf` follows so a compose never files onto a
  // stranger's conversation in the mirror.
  const threadId = m.threadId ?? parent?.threadId ?? null;
  // The account is single-tenant in a mirror, so any message names it; the parent is the direct
  // source when there is one.
  const accountId = parent?.accountId ?? reader.list<EngineMessage>("message")[0]?.accountId ?? "";

  // OWN FROM — the sender's own identity: the mailbox's `mailbox` row where the mirror carries one
  // (`consent-cutline.ts` reads the same list); a Cloud tab's mirror carries none, so then the From
  // the mailbox's own Sent mail in the mirror wears, as its server writes it; then the address the
  // answered (or forwarded) letter was sent to, the user's on a letter they received; a bare empty
  // address last. The overlay is transient — the real row replaces it within a drain — but it is the
  // person's own letter on screen until then, and a forward's had no face and no name: it never
  // looked past `inReplyTo` for a parent.
  const mb = reader.list<{ id?: string; address?: string; name?: string }>("mailbox")
    .find((x) => x.id === mailboxId);
  const quoted = parent ?? (m.forwardOf ? reader.get<EngineMessage>("message", m.forwardOf) : null);
  const from: EmailAddress =
    typeof mb?.address === "string" && mb.address.length > 0
      ? { name: mb.name ?? null, address: mb.address }
      : ownSentFrom(reader, mailboxId) ?? quoted?.to?.[0] ?? { name: null, address: "" };

  return {
    id: ctx.uuid(),
    accountId,
    mailboxId,
    threadId,
    messageIdHeader: providerMessageId,
    ...(parent?.messageIdHeader ? { answersId: messageIdKey(parent.messageIdHeader) } : {}),
    subject,
    from,
    to,
    cc: m.cc ?? [],
    date: iso,
    // Not a `Destination`; an ingested Sent twin is filed the same way (`materialize.ts` reads the
    // native locator's folder for a row with no folder_state). It matches no view filter.
    folder: "Sent" as Folder,
    snippet: m.body.slice(0, 200),
    body: m.body,
    unread: false,
    // The files of this letter: what the request carried itself, plus the draft's files it named.
    hasAttachments: (m.attachments?.length ?? 0) > 0 || (m.draftFiles?.length ?? 0) > 0,
    attachmentCount: (m.attachments?.length ?? 0) + (m.draftFiles?.length ?? 0),
    sensitivity: { sensitive: false, category: null, no_ai: false, no_forward: false, no_kb: false, priority: false },
    triage: null,
    labels: [],
    remoteContent: "none",
    local: true,
    updatedAt: iso,
  } satisfies EngineMessage;
}

/** The From the mailbox's newest own Sent row in the mirror carries, or `null` with none there. */
function ownSentFrom(reader: EntityReader, mailboxId: string): EmailAddress | null {
  let newest: EngineMessage | null = null;
  for (const row of reader.list<EngineMessage>("message")) {
    if (row.mailboxId !== mailboxId || row.local === true || !row.from?.address || !isOwnSent(row)) continue;
    if (newest === null || (row.date ?? "") > (newest.date ?? "")) newest = row;
  }
  return newest ? { name: newest.from.name ?? null, address: newest.from.address } : null;
}

/**
 * The ONE source of truth for what each mutation MEANS locally. Both consumers
 * share it, so the optimistic view and the demo "server" can never disagree:
 *
 *  - the Engine turns effects into its optimistic OVERLAY (applied instantly,
 *    user-always-wins, dropped when the authoritative echo lands);
 *  - the FixturesAdapter turns the same effects into authoritative SyncChanges
 *    (it plays the server in ?demo mode and UI tests).
 */

export interface MutationEffect {
  type: string;
  id: string;
  /** The next entity state, or null ⇒ delete/tombstone. */
  entity: unknown | null;
  /** Present when this effect is a message folder transition. */
  move?: { from: Folder | null; to: Folder };
}

export interface EffectContext {
  now: () => Date;
  uuid: () => string;
  /** The verb's Idempotency-Key: a `draft_save` create writes it on the row it paints. */
  key?: string;
  /** The row the account already made for that create: not shown beside the letter that still waits. */
  row?: string;
}

const SEG_FOLDER: Record<string, Folder> = {
  screened: "ohmail/Screened",
  spam: "ohmail/Quarantine",
};

/**
 * WHERE A SCREENER DECISION FILES MAIL — **the one mapping, and there used to be three.** `mutations.ts` had two
 * (this and `destFolderOf`'s fallback chain) and `apps/webapp/app/shell/sender-screening.ts` had a third. While the
 * wire took only `{decision, scope}` they could not disagree about anything that mattered, because two of them were
 * describing a two-valued answer. `dest` now rides `POST /screener/:id` and each of the five buttons files somewhere
 * different, so three copies is three chances for the overlay to paint a folder the server did not write — the
 * delta-first contract's optimistic-parity rule, and the exact shape of the `feed_mark_seen` divergence. The server
 * computes the same answer from the same two fields (`screener-service.ts` — `dest ?? (decision === "yes" ?
 * YES_FOLDER : NO_FOLDER)`), so an overlay built from this function and the row that arrives on the next drain agree.
 */
export function decideFolder(
  m: Pick<Extract<EngineMutation, { kind: "screener_decide" }>, "decision" | "dest">,
): Folder {
  if (m.dest) return FOLDER_OF_VIEW[m.dest];
  return m.decision === "yes" ? "INBOX" : "ohmail/Screened";
}

/**
 * The FIXTURE world's answer, which is {@link decideFolder} plus one thing only the demo has:
 * a stored AI suggestion to fall back on when the press named no destination.
 *
 * `SEG_FOLDER` is consulted first for `screened`/`spam` and is redundant with `FOLDER_OF_VIEW`
 * — kept because the demo's own `ScreenerSenderDTO.ai.dest` vocabulary is not typed to the five
 * views, so an unknown string must still land somewhere sane rather than `undefined`.
 */
function destFolderOf(m: Extract<EngineMutation, { kind: "screener_decide" }>, sender: ScreenerSenderDTO): Folder {
  if (m.dest) return decideFolder(m);
  if (m.decision === "no") return "ohmail/Screened";
  const dest = sender.ai?.dest ?? "ohbox";
  return SEG_FOLDER[dest] ?? FOLDER_OF_VIEW[dest as keyof typeof FOLDER_OF_VIEW] ?? "INBOX";
}

/**
 * THE OVERLAY'S HALF OF "READING OR RE-FILING SPENDS THE RESURFACE". `MessageService.spendResurface` clears a
 * `resurfaced` state back to `none` inside every transaction that marks the row read or files it — `markSeen`, the
 * single-message PATCH both `feed_mark_seen` and the reply flow ride, and `move`. Wire parity (the rule stated on
 * `mark_seen` below) therefore REQUIRES the overlay to do the same: an overlay that flipped `unread` and left the pin
 * standing would hold a "Resurfaced" row at the top of the Ohbox for exactly as long as the drain takes, then drop it
 * — a row that jumps groups when the server answers, which is the divergence the parity rule exists to forbid.
 * Returns the `none` state row the server's UPDATE produces — state and `bubbleUpAt` cleared, `setAt` preserved,
 * `updatedAt` bumped — or `null` for a row that is not pinned.
 */

/**
 * The CALLER folds it into its own `message` entity (one effect per (type,id): a second message entity here would
 * silently overwrite the caller's `unread`/`folder` half) and pushes the `message_state` effect beside it.
 */
function spentResurface(msg: EngineMessage, iso: string): MessageStateDTO | null {
  if ((msg.triage?.state as string | undefined) !== "resurfaced") return null;
  return {
    messageId: msg.id,
    state: "none",
    bubbleUpAt: null,
    setAt: msg.triage?.setAt ?? iso,
    updatedAt: iso,
  };
}

/**
 * MAY A MOVE PUT A LETTER OF `mailboxId` INTO `folder`, as far as this mirror can tell: one of the six
 * places (News in either spelling), or one of the person's own folders of THAT mailbox, named exactly as
 * this mirror lists it and with no folder command standing on it. The server refuses anything else (422
 * `no_such_folder`, 409 `conflict`); the Imbox, ohmail's own tree and Sent are never listed. Trash and
 * Junk are refused by the server alone: this mirror holds no letter in either, and no menu offers them.
 */
export function movableInto(reader: EntityReader, mailboxId: string, folder: string): boolean {
  if (isOrganizedFolder(folder)) return true;
  return reader.list<FolderEntity>("folder").some((f) => f.mailboxId === mailboxId && f.name === folder && f.op == null);
}

/**
 * WHERE A MOVE OF `msg` INTO `folder` PUTS IT, or `null` when it puts it nowhere: the letter is there
 * already, or the folder is not one {@link movableInto} takes. The one answer the paint, the Ohbox's
 * filing (`filedOutOfOhbox`) and the Undo read, so a press the engine refuses spends no pin and offers
 * no Undo.
 */
export function moveLanding(reader: EntityReader, msg: EngineMessage, folder: string): Folder | null {
  if (msg.folder === folder || !movableInto(reader, msg.mailboxId, folder)) return null;
  // A person's folder rides in the row's `Folder` field as every synced row's path does: the server's
  // own projection casts the stored path the same way (`materialize.ts`, the message's folder).
  return folder as Folder;
}

function promotedRule(
  from: EmailAddress,
  scope: "sender" | "domain",
  destination: Folder,
  ctx: EffectContext,
  priority = 0,
): RuleDTO {
  const iso = ctx.now().toISOString();
  return {
    id: ctx.uuid(),
    kind: scope,
    match: scope === "domain" ? from.address.split("@")[1] ?? from.address : from.address,
    destination,
    priority,
    provenance: "promoted",
    enabled: true,
    stats: { hits: 0, lastHitAt: null, demotions: 0 },
    createdAt: iso,
    updatedAt: iso,
    // A press is a person's decision, stamped as theirs by the server.
    personDecided: true,
  };
}

/**
 * A DERIVED sender's decision: `m.senderId` is the REPRESENTATIVE MESSAGE id, so the effect is per-message moves
 * across everything that sender is holding, plus the promoted rule the server will also create. The Screener-folder
 * precondition is not a nicety: the server resolves `:id` against rows whose DESIRED FOLDER is `ohmail/Screener` only
 * (`screener-service.ts:257`), so a representative outside that folder is a 404 on the wire. Producing no effect
 * makes the engine reject it locally with the same verdict instead of moving mail optimistically and rolling it back
 * a round-trip later.
 */
function derivedScreenerEffects(
  reader: EntityReader,
  m: Extract<EngineMutation, { kind: "screener_decide" }>,
  ctx: EffectContext,
  iso: string,
): MutationEffect[] {
  const mirrored = reader.get<EngineMessage>("message", m.senderId);
  // A representative only the STORE holds (the mirror is windowed): the decide is still the
  // server's to apply, and the overlay takes the sender off the queue page it was pressed on.
  const stored = mirrored === undefined
    ? reader.list<ScreenerWaitingDTO>(SCREENER_WAITING_TYPE)
      .find((r) => r.kind === "sender" && r.messageId === m.senderId)
    : undefined;
  if (mirrored === undefined && (stored === undefined || stored.kind !== "sender")) return [];
  if (mirrored !== undefined && mirrored.folder !== FOLDER_OF_VIEW.screener) return [];
  const rep = mirrored ?? {
    from: { name: stored?.kind === "sender" ? stored.name : null, address: stored?.kind === "sender" ? stored.address : "" },
  };

  const key = senderKey(rep.from.address);
  // The folder the SERVER will write, computed from the same two fields it reads. `m.dest` is
  // honoured now — it is on the wire. While it was not, this had to ignore it and the surface
  // composed a follow-up `move`, which is the composition that lost a race against the decide's
  // own `folder_state` write and filed bulk mail to the Ohbox for senders admitted to Reads.
  const destination = decideFolder(m);
  // A decision files and marks nothing read, as the server's decide: "&read" is its own `mark_seen`.
  const scope = m.scope ?? "sender";
  /* THE SERVER'S BAG, LETTER BY LETTER: the scope's held letters, each moved only where the server's
     press moves it (`heldMovesOnPress`, core's copy of `screener-apply.ts`'s rule). A domain press
     leaves another address's claim, and a letter nobody checked, at the gate; that sender stays. */
  const inScope = (address: string): boolean =>
    scope === "domain" ? domainOfAddress(senderKey(address)) === domainOfAddress(key) : senderKey(address) === key;
  // A removed mailbox's letters stay where they are: the server writes none of them (`heldElsewhere`).
  const gone = new Set(screenerWaitingOf(reader)?.page.gone ?? []);
  const confirmed = m.confirmedIds === undefined ? null : new Set(m.confirmedIds);
  const gate = reader.list<EngineMessage>("message")
    .filter((x) => x.folder === FOLDER_OF_VIEW.screener && inScope(x.from.address) && !gone.has(x.mailboxId) && (confirmed === null || confirmed.has(x.id)));
  // Both decisions move only the selected share and create no rule.
  const waiting = stored?.kind === "sender" ? stored : undefined;
  const share = !!waiting?.share || isRelayShare(rep.from.address, rep.from.name,
    mirrored?.subject ?? waiting?.subject, mirrored?.snippet ?? waiting?.snippet);
  // A decision for a domain leaves another sender's letters with that sender's own rule, "ask me again" included.
  const ruled = scope === "domain" ? ownRuleAddresses(rulesList(reader), destination) : new Set<string>();
  const moves = (x: EngineMessage): boolean => !isRelayShare(x.from.address, x.from.name, x.subject, x.snippet) && heldMovesOnPress({
    check: heldCheckOf(x.senderCheck), from: x.from.address, auth: x.authVerdict,
  }, key) && (senderKey(x.from.address) === key || !ruled.has(senderKey(x.from.address)));
  const moveOf = (msg: EngineMessage): MutationEffect => ({
    type: "message",
    id: msg.id,
    entity: { ...msg, folder: destination, ...filedIn(msg, destination, iso), updatedAt: iso } satisfies EngineMessage,
    move: { from: msg.folder, to: destination },
  });
  /* A SCREEN-OUT OF A LIST'S CLAIMS files those letters alone where the store's queue says so (a list
     the person let in, `claimsOnly`), as the server's press does: no rule, and the row stays while the
     list's own held mail waits. */
  const alone = reader.list<ScreenerWaitingDTO>(SCREENER_WAITING_TYPE)
    .some((r) => r.kind === "sender" && r.claimsOnly === true && senderKey(r.address) === key);
  const individual = share ? gate.filter(x => x.id === m.senderId) : alone && m.decision === "no" && scope === "sender"
    ? gate.filter((x) => x.senderCheck?.reason === "impersonation" && moves(x))
    : [];
  if (share || individual.length > 0) {
    const effects = individual.map(moveOf);
    if (gate.length === individual.length) {
      for (const row of reader.list<ScreenerWaitingDTO>(SCREENER_WAITING_TYPE)) {
        if (row.kind === "sender" && senderKey(row.address) === key) effects.push({ type: SCREENER_WAITING_TYPE, id: row.id, entity: null });
      }
    }
    return effects;
  }
  const kept = new Set(gate.filter((x) => !moves(x)).map((x) => senderKey(x.from.address)));
  const effects: MutationEffect[] = gate.filter(moves).map(moveOf);

  // The decide lifts an address rule over its domain's (`screener-apply.ts#liftOverDomain`), and
  // stamps the backlog when past mail is asked for; the overlay writes what the server will.
  const lifted = scope === "sender"
    ? outrankCoveringDomains(rulesList(reader), { kind: "rule_create", ruleKind: "sender", match: key, destination })
    : null;
  const liftedPriority = lifted?.kind === "rule_create" ? lifted.priority ?? 0 : 0;
  const match = scope === "domain" ? domainOfAddress(key) : key;
  /* ONE RULE PER KEY, as the server writes it (`applyScreenerDecision`): the subject's bare key
     converges onto its ACTING row (on before paused), which takes the decision — the place, on,
     the higher priority, a manual or migrated provenance kept — and its twins go. A key with no
     row gets the promoted rule. */
  const under = match ? rulesList(reader).filter((r) => r.kind === scope && ruleMatchKey(r.match) === match
    && (r.subjectContains ?? "").trim() === "" && (r.bodyContains ?? "").trim() === "") : [];
  const acting = twinWinner(under.filter((r) => r.enabled)) ?? under[0];
  if (acting === undefined) {
    const rule = {
      ...promotedRule(rep.from, scope, destination, ctx, liftedPriority),
      retro: { requestedAt: m.applyRetro === false ? null : iso, doneAt: null },
    };
    effects.push({ type: "rule", id: rule.id, entity: rule });
  } else {
    const moved = canonicalDestination(acting.destination) !== canonicalDestination(destination) || !acting.enabled;
    // A person's first yes on a domain rule asks for the walk, as the server's press does: it is consent.
    const consents = scope === "domain" && m.decision === "yes" && acting.personDecided !== true;
    effects.push({ type: "rule", id: acting.id, entity: {
      ...acting, destination, enabled: true, priority: Math.max(acting.priority, liftedPriority),
      provenance: acting.provenance === "manual" || acting.provenance === "migrated" ? acting.provenance : "promoted",
      ...((moved || consents) && m.applyRetro !== false ? { retro: { requestedAt: iso, doneAt: null } } : {}),
      personDecided: true,
      updatedAt: iso,
    } });
    for (const twin of under) if (twin.id !== acting.id) effects.push({ type: "rule", id: twin.id, entity: null });
  }
  // The subject leaves the store's queue page too, so the count drops at the press — except a sender
  // at the domain the server keeps waiting: a claim of theirs the press leaves (the page's `marked`,
  // over every held letter of theirs) or a letter of theirs this overlay left at the gate.
  for (const row of reader.list<ScreenerWaitingDTO>(SCREENER_WAITING_TYPE)) {
    if (row.kind !== "sender") continue;
    const rowKey = senderKey(row.address);
    const leaves = (rowKey === key && !kept.has(rowKey)) || (scope === "domain" && domainOfAddress(rowKey) === match
      && row.marked !== true && !kept.has(rowKey));
    if (leaves) effects.push({ type: SCREENER_WAITING_TYPE, id: row.id, entity: null });
  }
  return effects;
}

/**
 * Compute the entity-level effects of a mutation against the current local
 * state. Unknown targets yield [] — the caller decides whether that is a no-op
 * or a rejection.
 */
/** In a pile or pinned: not in Earlier and not on screen, so a read of it is never an open read. */
function parkedOrPinned(msg: EngineMessage): boolean {
  const s = msg.triage?.state;
  return s != null && s !== "none";
}

/** The newest open read a mirror holds, keyed on its message stamp: one scan per mirror version. */
const newestOpenRead = new WeakMap<EntityReader, { v: number; newest: number }>();
let openReadFloorScans = 0;
/** How many whole-mirror scans the floor has made — the cost arm reads it; nothing else may. */
export function openReadFloorScanCount(): number {
  return openReadFloorScans;
}

/**
 * The instant an open read paints: `now`, or 1 ms above the newest open read the mirror holds. The
 * scan runs once per mirror version. A reader that cannot list refuses rather than painting `now`.
 */
function openReadFloor(reader: EntityReader, now: Date): string {
  if (typeof reader.list !== "function") throw new Error("an open read needs a reader that can list messages");
  const v = typeof reader.stampOf === "function" ? reader.stampOf("message")
    : typeof reader.version === "function" ? reader.version() : null;
  let hit = v === null ? undefined : newestOpenRead.get(reader);
  if (!hit || hit.v !== v) {
    openReadFloorScans++;
    let newest = Number.NEGATIVE_INFINITY;
    for (const msg of reader.list<EngineMessage>("message")) {
      const t = msg.openReadAt == null ? Number.NaN : Date.parse(msg.openReadAt);
      if (Number.isFinite(t) && t > newest) newest = t;
    }
    hit = { v: v ?? 0, newest };
    if (v !== null) newestOpenRead.set(reader, hit);
  }
  return new Date(Math.max(now.getTime(), hit.newest + 1)).toISOString();
}

/** A move into the Ohbox records when it filed the letter there, as the server's move-to-INBOX change row does. */
function filedIn(msg: EngineMessage, to: string, iso: string): { filedInAt?: string } {
  return to === FOLDER_OF_VIEW.ohbox && msg.folder !== FOLDER_OF_VIEW.ohbox ? { filedInAt: iso } : {};
}

export function mutationEffects(reader: EntityReader, m: EngineMutation, ctx: EffectContext): MutationEffect[] {
  const effects = effectsOf(reader, m, ctx);
  if (effects.length === 0 || !("release" in m) || !m.release) return effects;
  const { from, to, messageIds } = m.release;
  return [...effects, ...messageIds.flatMap((messageId) => effectsOf(reader, {
    kind: "move", messageId, from, folder: to, pressRule: true,
  }, ctx))];
}

function effectsOf(reader: EntityReader, m: EngineMutation, ctx: EffectContext): MutationEffect[] {
  const iso = ctx.now().toISOString();

  switch (m.kind) {
    case "move": {
      const msg = reader.get<EngineMessage>("message", m.messageId);
      // Nothing to paint: the letter is gone or already there, or the server would refuse the folder.
      const to = msg ? moveLanding(reader, msg, m.folder) : null;
      if (!msg || to === null) return [];
      // Re-filing spends the resurface — the server's `move` clears the pin in the same
      // transaction, so the overlay unpins with the same gesture (see `spentResurface`).
      const spent = spentResurface(msg, iso);
      // As the server stamps it: a move is a person's placement; a rule press's keeps what stood.
      const { placeDecided, ...rest } = msg;
      const decided = m.pressRule === true ? placeDecided === true : true;
      const effects: MutationEffect[] = [{
        type: "message",
        id: msg.id,
        entity: {
          ...rest, folder: to, ...filedIn(msg, to, iso), ...(decided ? { placeDecided: true as const } : {}), ...(spent ? { triage: spent } : {}), updatedAt: iso,
        } satisfies EngineMessage,
        move: { from: msg.folder, to },
      }];
      // At the settled record's id (`stateRecordIdOf`) — a pin the mirror holds under the
      // server's row uuid would otherwise stand unspent beside this `none` for the round trip.
      if (spent) effects.push({ type: "message_state", id: stateRecordIdOf(reader, msg.id), entity: spent });
      return effects;
    }

    case "message_delete": {
      const msg = reader.get<EngineMessage>("message", m.messageId);
      if (!msg) return [];
      // The tombstone IS the optimistic view: `entity: null` drops the row from every selector
      // the instant the user presses delete, exactly what the server's `delete` change will do
      // authoritatively on the next drain. Nothing else moves — the physical ride to \Trash is
      // the worker's, and a rejection (422 no_trash_folder) rolls the overlay back whole.
      const spent = spentResurface(msg, iso);
      const effects: MutationEffect[] = [{ type: "message", id: msg.id, entity: null }];
      if (spent) effects.push({ type: "message_state", id: stateRecordIdOf(reader, msg.id), entity: spent });
      return effects;
    }

    case "triage_set": {
      const msg = reader.get<EngineMessage>("message", m.messageId);
      if (!msg) return [];
      // The SETTLED record's id when the mirror holds one (the server's row uuid), the message
      // id when it does not — see `stateRecordIdOf`. Writing at the message id while a settled
      // record stands would put the message in two piles at once for the whole round trip.
      const recordId = stateRecordIdOf(reader, m.messageId);
      if (m.state === "none") {
        /**
         * UN-PARKING RE-HOMES A READ ROW AT ITS OWN DATE — the overlay half of
         * `TriageService.setState`'s re-homing (wire parity, the rule stated on `mark_seen`).
         * The server re-stamps `lastReadAt = date` when a READ row leaves a bottom pile, so
         * "Earlier" files it at its chronological position instead of wherever the pre-park
         * glance stamped it; an overlay that kept the old stamp would show the row at the top
         * of "Earlier" for exactly one drain and then jump it down — the visible reorder the
         * parity rule exists to forbid. Same three scopes as the server: only `none`, only
         * from a bottom pile, only a read row.
         */
        const leftPile = ["reply_later", "set_aside", "bubbled_up", "muted"]
          .includes((msg.triage?.state as string | undefined) ?? "");
        // The server's own scopes, mirrored: a DATELESS row keeps its stamp
        // (nulling it would file the row into the unstamped basement — the "lost" this exists
        // to remove), and a stamp NEWER than the pile entry is a fresh deliberate act that
        // wins (ISO strings compare lexicographically).
        // An Undo restores the open read the press ended instead (the server's same three bounds).
        const restore = m.restoreOpenReadAt;
        const rehomed = restore === undefined && leftPile && !msg.unread && msg.date != null
          && (msg.lastReadAt == null || (msg.triage?.setAt != null && msg.lastReadAt <= msg.triage.setAt))
          ? { lastReadAt: msg.date }
          : {};
        const restored = restore !== undefined && !msg.unread && msg.openReadAt == null && Number.isFinite(Date.parse(restore))
          ? { openReadAt: new Date(Math.min(Date.parse(restore), ctx.now().getTime())).toISOString() }
          : {};
        return [
          { type: "message_state", id: recordId, entity: null },
          { type: "message", id: msg.id, entity: { ...msg, triage: null, ...rehomed, ...restored, updatedAt: iso } },
        ];
      }
      const state: MessageStateDTO = {
        messageId: m.messageId,
        state: m.state,
        // The wire keeps `bubbleUpAt` for exactly one state, so the overlay must too — the
        // server drops it on every other state, and an overlay showing a date the next delta
        // then removes would be the two halves of one mutation disagreeing.
        bubbleUpAt: m.state === "bubbled_up" ? m.bubbleUpAt ?? null : null,
        setAt: iso,
        updatedAt: iso,
      };
      // Resurfacing DOES NOT touch read state (owner ruling 2026-08-26). The overlay used to
      // force `unread: true` + `lastReadAt: null` for `resurfaced` — wire parity with a server
      // arm that has been removed for making pins arrive bold whatever their real state. The
      // pin is the attention signal; the message keeps its genuine read state on both sides.
      // A pile or a pin ENDS the open read (wire parity with `TriageService.setState`): another act
      // has handled the row, and leaving the pile files it at arrival.
      return [
        { type: "message_state", id: recordId, entity: state },
        { type: "message", id: msg.id, entity: { ...msg, triage: state, openReadAt: null, updatedAt: iso } },
      ];
    }

    case "screener_decide": {
      // A fixture row wins, exactly as it does in `screenerSegments()`. With none, the
      // sender is DERIVED from the message mirror and `m.senderId` is a message id.
      const sender = reader.get<ScreenerSenderDTO>("screener_sender", m.senderId);
      if (!sender) return derivedScreenerEffects(reader, m, ctx, iso);
      const scope = m.scope ?? sender.scope ?? "sender";
      const destination = destFolderOf(m, sender);
      const effects: MutationEffect[] = [];

      if (m.decision === "yes") {
        const heldIds = m.confirmedIds === undefined ? null : new Set(m.confirmedIds);
        const heldMail = heldIds === null ? sender.held : sender.held.filter((held) => heldIds.has(held.id));
        // Yes → the sender's held mail is filed into the destination; "&read"
        // seen-semantics: the held mail lands already-seen (previously_seen,
        // not new_for_you). The waiting entry disappears; a promoted rule
        // remembers the decision.
        heldMail.forEach((held, i) => {
          const msg: EngineMessage = {
            id: ctx.uuid(),
            accountId: "demo",
            mailboxId: "lichtgrat",
            threadId: null,
            messageIdHeader: null,
            subject: held.subject,
            from: sender.from,
            to: [],
            cc: [],
            date: new Date(ctx.now().getTime() - i * 60_000).toISOString(),
            folder: destination,
            snippet: held.body.split("\n")[0] ?? "",
            unread: !m.read,
            hasAttachments: false,
            attachmentCount: 0,
            sensitivity: { sensitive: false, category: null, no_ai: false, no_forward: false, no_kb: false, priority: false },
            triage: null,
            labels: [],
            remoteContent: held.trackerNote ? "blocked" : "none",
            updatedAt: iso,
            body: held.body,
            time: held.time,
            ...(held.trackerNote ? { trackerNote: held.trackerNote } : {}),
          };
          effects.push({ type: "message", id: msg.id, entity: msg });
        });
        effects.push({ type: "screener_sender", id: sender.id, entity: null });
      } else {
        // No → the sender moves to the screened-out ledger (reversible; the
        // fixture world keeps the entry, segment-flipped). The whole held bag
        // travels with it — screening out holds mail, it never discards it.
        /* NO STAMP MINTED HERE. This wrote `iso.slice(0, 10)` — `2026-09-22`, a shape no other
           stamp on the screen wears — and the sheet then guessed the vocabulary back by regex
           and printed the word "today". The guess had no expiry: the entity is durable, so the
           row still said "today" on any later day. A mutation has no zone and no locale and
           cannot form a display stamp; the row keeps the one it already has, derived, which is
           also the one the re-derived row will show. */
        effects.push({
          type: "screener_sender",
          id: sender.id,
          entity: {
            ...sender,
            segment: destination === FOLDER_OF_VIEW.spam ? "spam" : "screened_out",
            updatedAt: iso,
          } satisfies ScreenerSenderDTO,
        });
      }
      const rule = promotedRule(sender.from, scope, destination, ctx);
      effects.push({ type: "rule", id: rule.id, entity: rule });
      return effects;
    }

    case "tag_assign": {
      const msg = reader.get<EngineMessage>("message", m.messageId);
      if (!msg) return [];
      const labels = m.labels ?? (
        m.assigned
          ? [...new Set([...msg.labels, m.tagId])]
          : msg.labels.filter((l) => l !== m.tagId)
      );
      return [{ type: "message", id: msg.id, entity: { ...msg, labels, updatedAt: iso } }];
    }

    /**
     * A tag row and nothing else. An empty name yields no effects: the server answers 400,
     * and a nameless tag is not a thing any list can render.
     *
     * `hue` defaults to `moss` here and is NOT sent unless the caller chose one — the server
     * defaults to the same value, so the optimistic row and the echo agree without the client
     * asserting a colour it did not pick.
     */
    case "tag_create": {
      const name = m.name.trim();
      if (name === "") return [];
      const tag: TagDTO = {
        id: m.tagId,
        name,
        hue: m.hue ?? "moss",
        createdAt: iso,
        updatedAt: iso,
      };
      return [{ type: "tag", id: tag.id, entity: tag }];
    }

    /**
     * The rename, on the row the mirror already holds. Unknown id yields [] — the engine
     * reports that as a rejection, which is right: the tag was deleted under the cursor.
     */
    case "tag_rename": {
      const tag = reader.get<TagDTO>("tag", m.tagId);
      const name = m.name.trim();
      if (!tag || name === "") return [];
      return [{ type: "tag", id: tag.id, entity: { ...tag, name, updatedAt: iso } satisfies TagDTO }];
    }

    /**
     * The recolour, on the row the mirror already holds — the {@link tag_rename} shape, one
     * field over. Unknown id yields [] (rejected: the tag was deleted under the cursor); an
     * empty hue yields [] (the server would 400 it, and a hue is never blank from a picker).
     */
    case "tag_recolor": {
      const tag = reader.get<TagDTO>("tag", m.tagId);
      const hue = m.hue.trim();
      if (!tag || hue === "") return [];
      return [{ type: "tag", id: tag.id, entity: { ...tag, hue, updatedAt: iso } satisfies TagDTO }];
    }

    /**
     * THE TOMBSTONE **AND** EVERY MESSAGE THAT CARRIED IT.
     *
     * `TagsService.remove` deletes the `message_tags` rows in the same transaction and emits
     * one `message` change per affected message. Mirroring only the tag would leave the id in
     * each message's `labels` until the next drain — and `tagsOfMessage` filters ids the
     * mirror does not know, so the chip would vanish anyway while `labels` stayed wrong. Two
     * representations of one fact, disagreeing for as long as the drain takes.
     */
    case "tag_delete": {
      const tag = reader.get<TagDTO>("tag", m.tagId);
      if (!tag) return [];
      const effects: MutationEffect[] = reader
        .list<EngineMessage>("message")
        .filter((msg) => msg.labels.includes(m.tagId))
        .map((msg) => ({
          type: "message" as const,
          id: msg.id,
          entity: { ...msg, labels: msg.labels.filter((l) => l !== m.tagId), updatedAt: iso },
        }));
      effects.push({ type: "tag", id: tag.id, entity: null });
      return effects;
    }

    /**
     * ═══ THE FOLDER VERBS — pending MARKERS, never pretended completion (types.ts carries the model). Each effect
     * paints what the server will confirm in seconds via the wake channel; none of them re-spells a message's folder
     * locally, because `FolderEntity.name` keeps the mailbox's truth until the worker lands the change and every join
     * stays consistent. ═══ CREATE — the full optimistic row under the client-local id (`tag_create`'s rule: the two
     * ids never coexist). The owning address is borrowed from a sibling entity of the same mailbox — with one mailbox
     * the rail shows no labels, and the server echo replaces the row in the same breath. An empty name yields no
     * effects; the surface validates the rest (`folderNameError`) before dispatching.
     */
    case "folder_create": {
      const name = m.name.trim();
      if (name === "") return [];
      const sibling = reader.list<FolderEntity>("folder").find((f) => f.mailboxId === m.mailboxId);
      const folder: FolderEntity = {
        id: m.folderId,
        name,
        mailboxId: m.mailboxId,
        mailbox: sibling?.mailbox ?? "",
        updatedAt: iso,
        op: { kind: "create" },
      };
      return [{ type: "folder", id: folder.id, entity: folder }];
    }

    /** RENAME — the marker and the target; the name itself settles with the worker's swap. */
    case "folder_rename": {
      const folder = reader.get<FolderEntity>("folder", m.folderId);
      const name = m.name.trim();
      if (!folder || name === "" || name === folder.name) return [];
      return [{
        type: "folder", id: folder.id,
        entity: { ...folder, op: { kind: "rename", to: name }, updatedAt: iso } satisfies FolderEntity,
      }];
    }

    /**
     * DELETE — the marker only. The row ghosts in the rail ("deleting…") and disappears when
     * the worker's tombstones drain; hiding it instantly would claim a mailbox state that can
     * still fail, and the failure's honest sentence needs a row to stand on.
     */
    case "folder_delete": {
      const folder = reader.get<FolderEntity>("folder", m.folderId);
      if (!folder) return [];
      return [{
        type: "folder", id: folder.id,
        entity: { ...folder, op: { kind: "delete" }, updatedAt: iso } satisfies FolderEntity,
      }];
    }

    /**
     * DISMISS — only a FAILED command has one. A failed create tombstones (nothing on the
     * server answers to the row); anything else sheds its marker and stands as the mailbox
     * has it. No marker, no error ⇒ nothing to dismiss ⇒ rejected, which is right: the row
     * settled under the cursor.
     */
    case "folder_op_dismiss": {
      const folder = reader.get<FolderEntity>("folder", m.folderId);
      if (!folder || !folder.op || folder.op.error === undefined) return [];
      if (folder.op.kind === "create") {
        return [{ type: "folder", id: folder.id, entity: null }];
      }
      const { op: _op, ...settled } = folder;
      return [{ type: "folder", id: folder.id, entity: { ...settled, updatedAt: iso } satisfies FolderEntity }];
    }

    case "feed_mark_seen": {
      // THE VIEW'S FOLDER, BY CONSTRUCTION — the whole point of the widened verb. An id from
      // any other folder is dropped here exactly as the wire-parity rule on `mark_seen` below
      // demands, and the waterline row is the VIEW'S own (`waterlineIdOf`), so leaving Receipts
      // can never move Reads' line.
      const view = m.view ?? "reads";
      // Both spellings of the News folder are the News feed: until the organizer renames it, the
      // pile's rows carry the pre-0.22 name, and a `===` here left the anchor unfindable and the
      // line undrawn on exactly those mailboxes.
      const want = canonicalDestination(FOLDER_OF_VIEW[view]);
      const feed = reader
        .list<EngineMessage>("message")
        .filter((msg) => canonicalDestination(msg.folder) === want);
      // The ids ride a Set, not a per-row scan: a long News list with many read cards would
      // otherwise scan the whole id array once per feed row. Same membership, one lookup each.
      const wanted = m.messageIds ? new Set(m.messageIds) : null;
      const targets = wanted
        ? feed.filter((msg) => wanted.has(msg.id))
        : feed.filter((msg) => msg.unread);
      // `lastReadAt` beside `unread`, exactly as the server writes it: the seen pill reads it, and
      // an overlay that left it alone would disagree with the answer that replaces it.
      const effects: MutationEffect[] = targets.map((msg): MutationEffect => ({
        // NO `spentResurface`, and that is wire parity, not an omission: this verb is a GLANCE
        // by construction (the per-card dwell, the leave-commit — nobody pressed anything), and
        // its wire side is `PATCH /messages/:id { unread: false, via: "glance" }` per id — a
        // request the server answers by marking read WITHOUT spending the pin (owner ruling
        // 2026-08-26: the read sticks; placement in Resurface is the signal, answered only by
        // dealing with the row). An overlay that unpinned here would drop a pin the server keeps.
        type: "message",
        id: msg.id,
        entity: { ...msg, unread: false, lastReadAt: iso, updatedAt: iso },
      }));
      // An Undo's line is put back as it was, the one write that may move it back.
      if (m.line !== undefined) {
        effects.push({ type: "view_meta", id: waterlineIdOf(view), entity: m.line });
        return effects;
      }
      // THE LINE MOVES ONLY ON AN EXPLICIT ANCHOR. `upToId` is the leave commit — the newest
      // message that was on screen, above which the line renders (`WaterlineMeta`). A sweep
      // that passes ids alone leaves the line where the last visit put it: "new since last
      // visit" may not drift mid-visit. The anchor must be IN the view's folder — an anchor
      // the partition could not find would draw no line at all.
      const anchor = m.upToId ? feed.find((msg) => msg.id === m.upToId) : undefined;
      if (anchor) {
        // The line never moves back; the held row is re-stated so the verb is not refused as empty.
        const held = reader.get<WaterlineMeta>("view_meta", waterlineIdOf(view));
        effects.push({
          type: "view_meta",
          id: waterlineIdOf(view),
          entity: held && lineHoldsAbove(reader, view, anchor, ctx.now().getTime())
            ? held
            : { newestSeenId: anchor.id, at: iso, anchorAt: new Date(storeInstantOf(anchor)).toISOString() } satisfies WaterlineMeta,
        });
      }
      return effects;
    }

    case "mark_seen": {
      // NO FOLDER FILTER, and that is the entire difference from `feed_mark_seen` above. The wire side PATCHes
      // exactly `m.messageIds`; this flips exactly `m.messageIds`. Any predicate here that the wire does not also
      // apply is a divergence between the optimistic view and the server — which is the bug that made
      // `feed_mark_seen` unusable outside Reads, and it is the reason this branch looks boringly literal. An id the
      // mirror does not know is dropped (there is no entity to produce), so a selection of entirely unknown ids
      // yields [] and the engine reports it as a rejection rather than pretending to have applied something.
      // `lastReadAt` travels with the flag in BOTH directions, as the server writes it. `openReadAt` is painted on an
      // OPEN READ (`m.openRead`, set by `Engine.enrich`) for the rows that were unread — the server's own scope — and
      // cleared by every unread, so the overlay and the answer that replaces it agree. The instant is floored above the
      // newest open read in the mirror: a device clock behind the API cannot drop the row under an earlier one for a drain.
      const paintedAt = m.openRead && !m.unread ? openReadFloor(reader, ctx.now()) : null;
      /* DONE PLACES THE LETTER: a spent pin takes the read's instant as its place, the server's
         `spendResurface` in the same transaction, so a resurfaced letter released with Done stands
         at the top of Earlier from the press's first frame. Floored like the open read. */
      let doneAt: string | null = null;
      const placeOfDone = (): string => (doneAt ??= paintedAt ?? openReadFloor(reader, ctx.now()));
      const effects: MutationEffect[] = [];
      for (const id of m.messageIds) {
        const msg = reader.get<EngineMessage>("message", id);
        if (!msg) continue;
        // A DELIBERATE read spends the resurface, exactly as the batch route does in the same
        // transaction (`spendResurface`); marking unread must not touch triage — also the wire.
        // A GLANCE (`via: "glance"` — the Ohbox dwell commit) reads WITHOUT spending, and the
        // wire says so on the same request, so overlay and server agree (2026-08-26 ruling:
        // the read sticks, the pin is answered only by dealing with the row).
        // An Undo's read (`restoreOpenReadAt`) is no dealing with the row either: it spends nothing.
        const spent = m.unread || m.via === "glance" || m.restoreOpenReadAt !== undefined ? null : spentResurface(msg, iso);
        // Its restore, the server's bounds: a row holding no open read, in no pile, never after now.
        const back = !m.unread && m.restoreOpenReadAt && Object.hasOwn(m.restoreOpenReadAt, id) ? Date.parse(m.restoreOpenReadAt[id]!) : Number.NaN;
        const restored = Number.isFinite(back) && msg.openReadAt == null && !parkedOrPinned(msg)
          ? new Date(Math.min(back, ctx.now().getTime())).toISOString() : null;
        effects.push({
          type: "message",
          id,
          entity: {
            ...msg, unread: m.unread, lastReadAt: m.unread ? null : iso,
            openReadAt: m.unread ? null
              : spent ? placeOfDone()
              : restored ?? (paintedAt !== null && msg.unread && !parkedOrPinned(msg) ? paintedAt : (msg.openReadAt ?? null)),
            ...(spent ? { triage: spent } : {}), updatedAt: iso,
          },
        });
        // The settled record's id, as everywhere a resurface is spent — see `stateRecordIdOf`.
        if (spent) effects.push({ type: "message_state", id: stateRecordIdOf(reader, id), entity: spent });
      }
      return effects;
    }

    case "mail_send": {
      // ── SEND AGAIN: the held row itself goes to `sending`, never a second overlay row ─────
      if (m.again === true) {
        const held = m.draftId ? reader.get<EngineDraft>("draft", m.draftId) : undefined;
        if (!held) return [];
        return [{ type: "draft", id: held.id, entity: { ...held, status: "sending" as const, updatedAt: iso } }];
      }
      // ── A REPLY: the parent IS the mutation ───────────────────────────────────────────
      //
      // It supplies the recipient, the mailbox and the thread. An id the mirror does not know
      // yields [], which the engine reports as a rejection — better than composing a reply to
      // nobody and discovering it on the wire.
      const parent = m.inReplyTo === null ? null : reader.get<EngineMessage>("message", m.inReplyTo);
      if (m.inReplyTo !== null && !parent) return [];

      // ── A COMPOSE: the two things it cannot be sent without ───────────────────────────
      //
      // An empty envelope is refused here before `POST /drafts` can leave an orphan row.
      // `mailboxId` empty means the mirror could not name a mailbox to send from
      // (`sendingMailboxId`), and the server would 400 that too. Both yield [] ⇒ the engine
      // rejects locally with nothing on the wire.
      const mailboxId = m.mailboxId ?? parent?.mailboxId;
      if (!mailboxId) return [];
      const to = m.to ?? (parent ? [parent.from] : []);
      const cc = m.cc ?? [];
      const bcc = m.bcc ?? [];
      if (!hasSendRecipients({ to, cc, bcc })) return [];

      // ONE `draft` row at `sending`, complete in every field of `EngineDraft` so any future consumer that lists
      // drafts gets a whole entity rather than a half one. It carries a CLIENT uuid; the server's row arrives under
      // its own id on the next drain, and this overlay is dropped the moment the mutation resolves, so the two never
      // coexist. A SEND-LATER press (`m.sendAt`, mail 0077) paints `scheduled` with the picked time instead: nothing
      // is being delivered now, and the Scheduled surface must show the appointment the instant the press lands — the
      // same one-source rule as the wire, since the adapter reads the same field to pick `POST /drafts/:id/schedule`
      // over `/send`.

      // NOTE for the demo world: `FixturesAdapter` replays this same effect AUTHORITATIVELY, so a demo send leaves a
      // draft parked at `sending` forever — and a demo Send-later leaves a `scheduled` row the Scheduled group
      // renders, which is the honest demo of the feature (nothing in the demo ever sends). Harmless; revisit if an
      // Outbox ever renders `sending` rows.
      const draft: EngineDraft = {
        // An appointment's row keeps the press's key, so a cancel queued behind it finds it after a restart too.
        id: (m.sendAt ? ctx.key : undefined) ?? ctx.uuid(),
        mailboxId,
        // NO PARENT ⇒ NO THREAD, and `?? null` rather than `?? parent?.threadId` would have
        // been the same thing written less plainly. A compose that inherited a thread id
        // would file a stranger's mail onto an existing conversation in our own mirror even
        // though the outgoing headers were clean. A forward is the one `inReplyTo: null` send
        // that DOES carry a thread — `enrich` set `m.threadId` to its original's, matching
        // the In-Reply-To/References the server mints off that original.
        threadId: m.threadId ?? parent?.threadId ?? null,
        inReplyToMessageId: parent?.id ?? null,
        forwardOfMessageId: m.forwardOf ?? null,
        ...(m.forwardOf && m.forwardParts ? { forwardParts: m.forwardParts } : {}),
        ...(m.forwardSources !== undefined ? { forwardSources: m.forwardSources } : {}),
        subject: m.subject ?? (parent ? replySubject(parent.subject) : ""),
        body: m.body,
        to,
        // The overlay carries the same recipients as the envelope.
        cc,
        bcc,
        rationale: null,
        ...(m.sendAt
          ? {
            status: "scheduled" as const, sendAt: m.sendAt,
            ...(m.attachments && m.attachments.length > 0 ? { sendFiles: m.attachments.length, ...plannedNames(m) } : {}),
          }
          : { status: "sending" as const }),
        createdAt: iso,
        updatedAt: iso,
      };
      return [{ type: "draft", id: draft.id, entity: draft }];
    }

    /**
     * AUTOSAVE: CREATE (`draftId: null`) mints a client-local id for the overlay, exactly as `rule_create` and
     * `tag_create` do and for the same reason: the server's row does not exist yet, the overlay is dropped the moment
     * the mutation confirms, and the server's own row arrives in the echo — so the two ids never coexist. What is
     * different here is that the caller then ADOPTS the server's id (`MutationResult.entityId`), because the next
     * autosave has to reach the same row. UPDATE patches the row already in the mirror. An unknown id yields [] ⇒ the
     * engine rejects locally with `not_found` and nothing goes on the wire, which is right for a draft another device
     * deleted while this tab was typing. `status` is never written here: a draft is created at `draft` and only the
     * send route may move it.
     */

    /**
     * `mailboxId` is required for the create and refused when absent — the server would 400 it, and a row written
     * without one cannot be sent from anywhere.
     */
    case "draft_save": {
      if (m.draftId === null) {
        if (!m.mailboxId) return [];
        // Saved again before it left, under the same key: the same letter, on the row already shown.
        const shown = ctx.key === undefined ? undefined
          : reader.list<EngineDraft>("draft").find((d) => d.pendingCreate === ctx.key);
        const draft: EngineDraft = {
          id: shown?.id ?? ctx.uuid(),
          mailboxId: m.mailboxId,
          threadId: m.threadId ?? null,
          inReplyToMessageId: m.inReplyToMessageId ?? null,
          forwardOfMessageId: m.forwardOfMessageId ?? null,
          ...(m.forwardOfMessageId && m.forwardParts ? { forwardParts: m.forwardParts } : {}),
          ...(m.forwardSources !== undefined ? { forwardSources: m.forwardSources } : {}),
          ...(m.replyAlternate !== undefined ? { replyAlternate: m.replyAlternate } : {}),
          ...(m.attachmentNames !== undefined ? { attachmentNames: m.attachmentNames } : {}),
          subject: m.subject,
          body: m.body,
          to: m.to,
          cc: m.cc,
          bcc: m.bcc,
          rationale: null,
          status: "draft",
          ...(ctx.key !== undefined ? { pendingCreate: ctx.key } : {}),
          createdAt: shown?.createdAt ?? iso,
          updatedAt: iso,
        };
        return [
          { type: "draft", id: draft.id, entity: draft },
          ...(ctx.row !== undefined ? [{ type: "draft" as const, id: ctx.row, entity: null }] : []),
        ];
      }
      const existing = reader.get<EngineDraft>("draft", m.draftId);
      if (!existing) return [];
      return [{
        type: "draft",
        id: existing.id,
        entity: {
          ...existing,
          // The FIELDS the form owns. `status`, `threadId` and `inReplyToMessageId` are settled
          // at create and are not the form's to move. `mailboxId` IS the form's now — the From
          // pick re-targets the sending identity for as long as the row is a draft, the wire
          // carries it on the PUT, and an overlay that pinned the old one would show a From
          // line the send is not going to use. The server still refuses the move on any row
          // past `draft`, and that refusal rolls this overlay back like any other rejection.
          subject: m.subject,
          body: m.body,
          to: m.to,
          cc: m.cc,
          bcc: m.bcc,
          ...(m.mailboxId ? { mailboxId: m.mailboxId } : {}),
          ...(m.forwardOfMessageId !== undefined ? { forwardOfMessageId: m.forwardOfMessageId } : {}),
          ...(m.forwardParts !== undefined ? { forwardParts: m.forwardParts } : {}),
          ...(m.forwardSources !== undefined ? { forwardSources: m.forwardSources } : {}),
          ...(m.replyAlternate !== undefined ? { replyAlternate: m.replyAlternate } : {}),
          ...(m.attachmentNames !== undefined ? { attachmentNames: m.attachmentNames } : {}),
          // The markup the save states, so the next save reads it while this one is in flight.
          ...(m.html !== undefined ? { html: m.html } : {}),
          updatedAt: iso,
        } satisfies EngineDraft,
      }];
    }

    case "draft_discard": {
      const draft = reader.get<EngineDraft>("draft", m.draftId);
      if (!draft) return [];
      return [{ type: "draft", id: draft.id, entity: null }];
    }

    /**
     * ANSWER FOR AN UNCONFIRMED SEND — the row leaves the held state on screen at once, and authoritatively on the
     * next drain. `arrived` writes `sent`, which takes the row out of the Drafts list (the list renders
     * `draft`/`unverified`/interrupted rows). `not_arrived` writes `draft` AND clears `sendError`: the sentence was
     * about an appointment that is now definitively over, and leaving it would put a stale explanation on a row that
     * has just become ordinary — the same clearing the server does in the same transaction. An unknown id yields [] ⇒
     * the engine rejects locally without going near the wire, the right answer for a row a concurrent drain already
     * settled. A row the server finds already resolved is not an error there (the CAS makes a repeat the asked-for
     * state), so this overlay converges rather than rolling back.
     */
    case "draft_resolve": {
      const draft = reader.get<EngineDraft>("draft", m.draftId);
      if (!draft) return [];
      return [{
        type: "draft",
        id: draft.id,
        entity: {
          ...draft,
          status: m.outcome === "arrived" ? "sent" : "draft",
          sendError: null,
          sendAt: null,
          updatedAt: iso,
        } satisfies EngineDraft,
      }];
    }

    /**
     * CANCEL A SEND-LATER APPOINTMENT (mail 0077) — the row becomes an ordinary draft again,
     * instantly on screen and authoritatively on the next drain. An unknown id yields [] ⇒ the
     * engine rejects locally, the right answer for a row a concurrent drain already settled;
     * a row the server's claim beat to the punch is rejected BY THE SERVER (409 "already being
     * sent"), which rolls this overlay back — the row never falsely reads "cancelled".
     */
    case "draft_schedule_cancel": {
      const draft = reader.get<EngineDraft>("draft", m.draftId);
      if (!draft) return [];
      return [{
        type: "draft",
        id: draft.id,
        entity: { ...draft, status: "draft", sendAt: null, updatedAt: iso } satisfies EngineDraft,
      }];
    }

    case "draft_accept": {
      const draft = reader.get<EngineDraft>("draft", m.draftId);
      if (!draft) return [];
      return [{ type: "draft", id: draft.id, entity: { ...draft, accepted: true, updatedAt: iso } }];
    }

    /**
     * REVOKE — tombstones for the row and its key's twins, and NOTHING ELSE. The absent effects are the
     * specification. `screener_decide` produces one rule effect AND a `move` per held message, because deciding at
     * the gate genuinely re-files mail. Revoking does not: `RulesService.remove` deletes the row and its twins, one
     * `rule` delete each, and never reads `folder_state`. If
     * this branch also emitted moves, the optimistic view would re-sort a backlog the server is not going to touch,
     * and the next drain would silently put it all back — the user watching a thousand rows move and then un-move. An
     * unknown id yields [] ⇒ the engine rejects locally with `not_found` and nothing goes on the wire, which is the
     * right answer for a rule a concurrent drain already removed.
     */
    case "rule_delete": {
      const rule = reader.get<RuleDTO>("rule", m.ruleId);
      if (!rule) return [];
      // The row and every twin under its key, as the server's one-per-key DELETE takes them: a twin
      // left standing here would show the sender in its old place until the next drain.
      const key = ruleKeyOf(rule);
      const twins = rulesList(reader).filter((r) => r.id !== rule.id && ruleKeyOf(r) === key);
      return [rule, ...twins].map((r) => ({ type: "rule", id: r.id, entity: null }));
    }

    /**
     * Same rule about mail, same reason: `PATCH /rules/:id` writes the `rules` row and the
     * change log, and the routing pass consults rules when mail ARRIVES. Nothing already
     * filed moves, so nothing here produces a `message` effect.
     *
     * A no-op patch (the destination it already has) still yields an effect rather than [],
     * because [] is the engine's "target not found" signal and reporting a rejection for a
     * request the server would happily accept is the wrong error. The surface does not offer
     * the current destination as a choice anyway.
     */
    case "rule_update": {
      const rule = reader.get<RuleDTO>("rule", m.ruleId);
      if (!rule) return [];
      return [{
        type: "rule",
        id: rule.id,
        entity: {
          ...rule, destination: m.destination, updatedAt: iso,
          ...(m.enabled === undefined ? {} : { enabled: m.enabled }),
          // The server's answer, not a guess: a press naming the place makes the rule the person's,
          // an undo keeps what it was — so the Rules page's origin does not flip under the echo.
          provenance: m.keepProvenance !== true ? "manual"
            : m.restoreProvenance !== undefined && rule.provenance === "manual" ? m.restoreProvenance : rule.provenance,
          ...(m.priority === undefined ? {} : { priority: m.priority }),
          // The server re-arms the backlog on a retarget unless told not to, and on an explicit
          // yes; the finished stamp is its own to write, never this overlay's.
          ...(rearmsRetro(rule, m) ? {
            retro: {
              requestedAt: iso, doneAt: null,
              ...(m.refile === true ? { from: walkOwed(rule) ? null : rule.retro?.from ?? (canonicalDestination(rule.destination) as Folder) } : {}),
            },
          } : {}),
        } satisfies RuleDTO,
      }];
    }

    /**
     * One `rule` row, and NO `message` effect — the absence is the specification, as with `rule_delete`. A rule is
     * consulted when mail ARRIVES; nothing already filed moves because a rule was written. The dispatching surface
     * composes its own `move`s for the mail it can see, from the same scope, so the relocated mail and the written
     * rule can never disagree about whose mail this is. `provenance: "manual"` is not a guess — `RulesService.create`
     * inserts exactly that, and an optimistic `promoted` would flip under the echo. `priority` is the one sent, else 0 and
     * not sent (a new row starts at 0; a row already under the key keeps its own). The id is a client uuid; the
     * server's row arrives under its own, and the overlay drops when the echo carries the real row.
     */

    /**
     * Three local refusals, each mirroring a server 400 with nothing on the wire. An empty `match` yields [] —
     * unreachable from the sheet (a domain-less address is never offered domain scope), kept so it stays unreachable
     * rather than becoming a rule matching every malformed sender. A `subjectContains` term on a non-`sender` kind —
     * the server's `validSubjectContains` answers 400. And a term that trims to nothing: "" is a substring of every
     * subject, so storing it is a match-everything rule that reads as specific; dropping the field to create a bare
     * rule instead would silently widen the request the surface made. An explicit `null`/`undefined` still means "no
     * term" and creates the ordinary bare rule. `bodyContains` (mail 0052) gets the same two term refusals for the
     * same reasons.
     */
    case "rule_create": {
      if (m.match === "") return [];
      const raw = m.subjectContains;
      const term = typeof raw === "string" ? raw.trim() : "";
      if (typeof raw === "string" && term === "") return [];
      if (term !== "" && m.ruleKind !== "sender") return [];
      // The body term (mail 0052): the same two refusals by the same mechanism, so a blank or
      // mis-kinded third term is rejected locally with nothing on the wire rather than becoming
      // an optimistic row for a rule the server will refuse — or worse, a silently-broadened one.
      const rawBody = m.bodyContains;
      const bodyTerm = typeof rawBody === "string" ? rawBody.trim() : "";
      if (typeof rawBody === "string" && bodyTerm === "") return [];
      if (bodyTerm !== "" && m.ruleKind !== "sender") return [];
      const rule: RuleDTO = {
        id: ctx.uuid(),
        kind: m.ruleKind,
        match: m.match,
        destination: m.destination,
        priority: m.priority ?? 0,
        provenance: "manual",
        enabled: true,
        // TRIMMED, and `""` collapses to `null` — the same normalisation
        // `RulesService.validSubjectContains` applies, so the optimistic row and the echoed row
        // carry the same string rather than one with the user's trailing space and one without.
        subjectContains: term === "" ? null : term,
        // `validBodyContains`' normalisation, for the same one-string-both-rows reason.
        bodyContains: bodyTerm === "" ? null : bodyTerm,
        stats: { hits: 0, lastHitAt: null, demotions: 0 },
        createdAt: iso,
        updatedAt: iso,
        retro: { requestedAt: m.applyRetro === false ? null : iso, doneAt: null },
      };
      return [{ type: "rule", id: rule.id, entity: rule }];
    }
  }
}

/** A walk still owed that is not a re-filing (`rule-key.ts#owesWholeWalk`): a Change takes it whole. */
export function walkOwed(rule: RuleDTO): boolean {
  return rule.enabled && rule.retro != null && rule.retro.requestedAt !== null && rule.retro.doneAt === null
    && rule.retro.from == null;
}

/** `RulesService.update`'s re-arm: an explicit yes, or a moved destination unless told no. */
function rearmsRetro(rule: RuleDTO, m: Extract<EngineMutation, { kind: "rule_update" }>): boolean {
  // A re-filing starts only when the place moves on a rule that is on (`RulesService.update`).
  if (m.refile === true) return rule.enabled && canonicalDestination(m.destination) !== canonicalDestination(rule.destination);
  if (m.applyRetro === true) return true;
  if (m.applyRetro === false) return false;
  return canonicalDestination(m.destination) !== canonicalDestination(rule.destination);
}

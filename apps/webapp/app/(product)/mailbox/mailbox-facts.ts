import type { MailboxDTO } from "../../api-client";
import type { MailboxFacts } from "@ohmail/app-logic/mail-state/mail-state";

/**
 * One mailbox row, narrowed from the wire to what the shell may read. A module and not a closure in `CloudShell`,
 * because the closure made the most dangerous line untestable: every component test injects `MailboxFacts` through
 * the mocked provider, so none reaches the mapping — inverting the absent-role default left every case green, while
 * that line decides whether a claim banner appears on every install whose API predates the column.
 */

/**
 * So the mapping is a plain function driven by its own unit tests; `CloudShell` keeps the fetch. The rule every line
 * follows: an optional field is forwarded UNTOUCHED unless there is a reason to narrow — absent and `null` are
 * different answers, and a `?? null` at a seam destroys the difference (the import stamp and the pending-move count
 * were both broken exactly that way). The one field that IS narrowed says why in its own comment.
 */
export function toMailboxFacts(m: MailboxDTO, service?: MailboxFacts["service"]): MailboxFacts & { retryCount?: number } {
  return {

    // The From selector's value, and the only handle that stays unambiguous the day one
    // mailbox carries several addresses. The ladder in `mail-state.ts` does not read it.
    id: m.id,
    address: m.address,
    ...(service !== undefined ? { service } : {}),
    // The label the "me" recipient chip wears as the account's name. Nullable on the
    // wire and forwarded as such; the chip's fallback is the bare address.
    displayName: m.displayName ?? null,
    // Absent once the question was answered, and from a server that does not ask.
    ...(typeof m.senderNameOffer === "string" ? { senderNameOffer: m.senderNameOffer } : {}),
    ...(typeof m.senderNameDecidedAt === "string" ? { senderNameDecidedAt: m.senderNameDecidedAt } : {}),
    status: m.status,
    errorCode: m.errorCode ?? null,
    errorDetail: m.errorDetail ?? null,
    ...(typeof m.retryCount === "number" ? { retryCount: m.retryCount } : {}),
    ...(m.failedAt !== undefined ? { failedAt: m.failedAt } : {}),
    // Forwarded only as `true`: the desktop door's reading that the failure is a local server's own.
    ...(m.errorLocalServer === true ? { errorLocalServer: true } : {}),
    // Forwarded untouched: absent is "not stated", and only the Cloud-paired desktop states it.
    ...(m.storeRefusals ? { storeRefusals: m.storeRefusals } : {}),
    // WHY a `disabled` mailbox is disabled (mail 0027), when the organizer lease decided
    // it. Without this line the strip cannot tell a mailbox another install has claimed from a
    // mailbox the user removed, and answers both with "No mailbox connected, so nothing can
    // arrive" — which was true of neither. The RAW wire token travels; `mail-state.ts` owns
    // the mapping to copy, for the reason it owns `SYNC_BLOCK_REASONS`.
    disabledReason: m.disabledReason ?? null,
    syncBlockedReason: m.syncBlockedReason ?? null,
    syncBlockedSince: m.syncBlockedSince ?? null,
    // ── THE ORGANIZING ROLE AND ITS HOLDER (mail 0083) ──────────────────────────────────
    //
    // NARROWED, not forwarded: an unrecognised string becomes `organizer`, which is the safe
    // direction and the one this seam is tested for. Absent has the same answer, and for the
    // same reason — every install was an organizer before the column existed, so a server that
    // cannot say has not demoted anybody. The inverse default would put a claim banner over
    // every mailbox of every install whose API predates the column, and offer a button the
    // server would refuse. Inverting this line is a watched mutation and it goes red.
    organizerRole: m.organizerRole === "reader" ? "reader" : "organizer",
    // FORWARDED as-is with a null floor: the three fields inside are already nullable, and the
    // object is null AS A WHOLE when nobody is named, which is the shape the banner tests.
    /* SPREAD, not `?? null`: absent is a read that did not ANSWER the question, and `null` is the
       answer "nobody organizes this mailbox". The DTO declares this field non-optional and the
       service projects it unconditionally, so absent can only be an API older than the field —
       and collapsing the two made the first-run claim question treat a lagging read as a released
       mailbox, one press from authorizing a takeover nobody was offered. */
    ...("organizedBy" in m ? { organizedBy: m.organizedBy } : {}),
    organizerState: m.organizerState ?? null,
    // SPREAD: absent is a host that cannot say, which setup reads as looked (`holderAnswered`).
    ...("organizerChecked" in m ? { organizerChecked: m.organizerChecked } : {}),
    // SPREAD: absent is a server older than the field, whose every listed address reads as own.
    ...("addressIsOwn" in m ? { addressIsOwn: m.addressIsOwn } : {}),
    // FORWARDED UNTOUCHED, and the missing `?? null` is the point — the rule
    // `initialImportCompletedAt` below states, applied to a control rather than to a strip.
    // `null` is "nobody has agreed to this mailbox" and makes the claim offer eligible; ABSENT
    // is an API that predates the column and must NOT. A `?? null` here would collapse the
    // second into the first and offer "Organize here instead" on every row of every older
    // deployment.
    organizeConsentedAt: m.organizeConsentedAt,
    // ── THE ONCE-ONLY NOTICE'S TWO INSTANTS, AND WHAT THE PANE STILL SHOWS AFTERWARDS ────
    //
    // FORWARDED UNTOUCHED, on the rule the three fields below carry: absent is "this server
    // cannot say", and the notice is derived from a COMPARISON of the two. A `?? null` here
    // would turn an older deployment's silence into "changed, never acknowledged" and put a
    // sentence about a machine handover over every mailbox on it.
    organizerEventAt: m.organizerEventAt,
    organizerEventSeenAt: m.organizerEventSeenAt,
    // WHEN this install let the mailbox go, for the pane's permanent line. Untouched for the
    // same reason: absent is an older server, `null` is "not released", and only the second is
    // a fact about this mailbox.
    organizerReleasedAt: m.organizerReleasedAt,
    // The wall's pause (mail 0135), untouched on the same rule: absent keeps the release sentence.
    organizerParkedAt: m.organizerParkedAt,
    // THE TWO PENDING ASKS, untouched on the same rule: absent is an older server and withholds
    // the pending sentence, which is what such a server actually reports; `null` is "nothing
    // asked"; a stamp is a press the row has not answered yet.
    releaseRequestedAt: m.releaseRequestedAt,
    // WHY that ask has not finished (mail 0121): `sibling_lapse` is a clone's live claim, and
    // absent is an older server — the pending sentence stands, which is what it can truthfully say.
    releaseRefusal: m.releaseRefusal,
    takeoverAuthorizedAt: m.takeoverAuthorizedAt,
    // THE GAP OFFER'S COUNT (mail 0151), untouched on the same rule: absent is an older server and
    // `null` is no offer waiting. `gapOffers` reads it, and this seam dropping it kept the offer the
    // server counted off every web surface; `mailbox-facts-census.test.ts` reads
    // every field the server sends against this map.
    gapLetters: m.gapLetters,
    // Its stranger count (mail 0158), on the same rule.
    gapStrangers: m.gapStrangers,
    // WOULD A DECISION MADE HERE BE ACCEPTED. Untouched, and here the absent case is the one
    // that matters most: it degrades to the state that offers NO decision controls and names
    // the way out, which is the honest screen for a server that cannot answer the question.
    organizerAcceptsRequests: m.organizerAcceptsRequests,
    // HOW this mailbox is signed in. Forwarded untouched on the rule its neighbours carry:
    // absent is a server that cannot say, and it withholds one sentence rather than guessing at
    // a limitation that may not apply.
    authKind: m.authKind,
    // SPREAD: absent is none, or a server older than the field, and the edit form then asks after a refusal.
    ...("plaintextServers" in m ? { plaintextServers: m.plaintextServers } : {}),
    lastSyncAt: m.lastSyncAt,
    ...("inboxCheckedAt" in m ? { inboxCheckedAt: m.inboxCheckedAt } : {}),
    // WHEN the first import finished (mail 0038), or null while it has not. The ladder in
    // `mail-state.ts` reads it as a FLOOR — a null keeps the strip saying "still importing" past
    // the point this client's own mirror stops growing, so a partial mailbox cannot read as
    // complete. FORWARDED UNTOUCHED, and the missing `?? null` is the fix: the DTO field is
    // optional, and a bundle older than the column sends it ABSENT. Collapsing that `undefined`
    // to `null` — which is what `?? null` did — is exactly the value the floor reads as "not
    // finished", so it would pin "Syncing your mail" permanently over every non-empty mirror on
    // a deploy skew. The ladder distinguishes `=== null` (a real, ongoing import) from a missing
    // field (`undefined`, degrade to growth-only), and that distinction only survives if the
    // absent field arrives absent.
    initialImportCompletedAt: m.initialImportCompletedAt,
    ...("firstImportProgressUntil" in m ? { firstImportProgressUntil: m.firstImportProgressUntil } : {}),
    // How many of the user's own filings this mailbox has not applied yet. FORWARDED
    // UNTOUCHED, for the same reason the line above is: the field is optional, an older
    // server omits it, and the ladder gates on `typeof === "number"`. A `?? 0` here would
    // turn "this build cannot tell" into "nothing is outstanding" — the wrong answer in
    // precisely the case the field was added for.
    pendingMoves: m.pendingMoves,
    // WHY those filings are outstanding. SPREAD rather than assigned, which is a stronger rule
    // than the line above needs and the right one here: `filing` is an OBJECT, and assigning
    // `m.filing` when the wire did not carry one would put an explicit `undefined` on the facts —
    // indistinguishable from absent at every reader, but a key the desktop census counts as
    // present. A server that predates the field must produce a fact object with no `filing` key
    // at all, so the arm falls back to the count alone.
    ...("filing" in m ? { filing: m.filing } : {}),
    // Whether new mail is being fetched, by the same spread: absent is an older server and stays
    // absent, `null` is a server that does not say.
    ...("fetching" in m ? { fetching: m.fetching } : {}),
    // How much mail the SERVER says is in there (mail 0083) — the first pull's denominator.
    // FORWARDED UNTOUCHED, on the same rule as the line above and with the sharpest version of
    // its consequence: a `?? 0` here would turn "no folder of this mailbox has been counted
    // yet" — which is the state of every mailbox for the first minute of its life — into the
    // sentence "your mail server holds nothing", printed underneath a pull that is running.
    serverMessageCount: m.serverMessageCount,
    // WHERE A BUDGETED FIRST SYNC IS CONTINUING (mail 0115). FORWARDED UNTOUCHED on the rule
    // above: absent is an API that cannot say and `null` is "no pass stopped", and while both
    // leave the sentence unrendered today, a `?? null` here would be the seam destroying the
    // distinction rather than a reader choosing not to use it.
    firstSyncStopFolder: m.firstSyncStopFolder,
    // What this mailbox's submission server said it will accept. FORWARDED UNTOUCHED, on
    // the same rule as the two lines above: the field is optional, an older API omits it, and a
    // `?? null` here would erase the difference between "this API cannot say" and "the server
    // announced no ceiling". Both fall back to the same number at the compose surface today, so
    // nothing breaks either way — the `??` is left off because the seam is where that distinction
    // was destroyed the last two times, not because this consumer needs it.
    smtpMaxSizeBytes: m.smtpMaxSizeBytes,
    // SPREAD: absent is a server that cannot say whose word on a sender it reads, and keeps the disclosure.
    ...("providerConfirms" in m ? { providerConfirms: m.providerConfirms } : {}),
    // The provider's own Junk folder (mail 0065). FORWARDED UNTOUCHED on the rule above: absent
    // is an API that cannot say and `null` is a mailbox with no Junk folder, and while both make
    // the note render nothing today, a `?? null` here would be the seam destroying the
    // distinction rather than a reader choosing not to use it.
    junkFolder: m.junkFolder,
    // The recorded Sent folder (mail 0132), untouched on the same rule.
    sentFolder: m.sentFolder,
    // Why sending is not set up, untouched: absent is an older API and `null` is "settled".
    sendingUnsettledReason: m.sendingUnsettledReason,
    // The forwarding-detection pair (mail 0078), untouched: absent is an API older than the columns.
    inboundQuietSince: m.inboundQuietSince,
    inboundQuietDismissedAt: m.inboundQuietDismissedAt,
    // Never `?? new Date()`, and the comment that stood here was wrong about why. The server has
    // sent this since mail 0001 (`toDTO` reads a NOT NULL column), so the fallback exists only for
    // a stale cached bundle. It claimed to degrade to "no elapsed time"; it did not: a now-stamp
    // is perfectly parseable, so `minutesSince` answers 0, and `importFloorSpeaks` obeys the import
    // floor absolutely for 24 h measured from this value — re-stamped as NOW on every poll, the
    // bound can never elapse and the strip announces "Syncing your mail" for ever over a finished
    // mirror. The empty string is "the server did not say", and every reader treats an unparseable
    // stamp as unknown; the desktop's own narrowing carries the same rule.
    createdAt: m.createdAt ?? "",
  };
}

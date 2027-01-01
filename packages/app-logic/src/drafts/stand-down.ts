// Stored drafts carry the server's own English sentence for why a scheduled letter did not leave.
export const standDownReasonKeys: ReadonlyMap<string, string> = new Map([
  [
    "ohmail Cloud took over organizing this mailbox, so the scheduled send was not made here. Schedule it again where the mailbox is organized now.",
    "standDownSendCloud",
  ],
  [
    "ohmail on another machine took over organizing this mailbox, so the scheduled send was not made here. Schedule it again where the mailbox is organized now.",
    "standDownSendLocal",
  ],
  [
    "A phone took over organizing this mailbox, so the scheduled send was not made here. A phone sends scheduled mail only while ohmail is open on it. Schedule it again where the mailbox is organized now.",
    "standDownSendMobile",
  ],
  [
    "Another ohmail organizer took over this mailbox, so the scheduled send was not made here. Schedule it again where the mailbox is organized now.",
    "standDownSendUnknown",
  ],
  ["That time has passed. Pick a future time.", "scheduledTimePassed"],
  [
    "The scheduled time passed more than a day ago, so this was not sent. Review the message and send it again.",
    "scheduledTooLate",
  ],
  [
    "This message's files could not be read back on this computer, so it was not sent. Attach them again and send it.",
    "scheduledFilesLostHere",
  ],
  [
    "This message's files could not be read back, so it was not sent. Attach them again and send it.",
    "scheduledFilesLost",
  ],
  [
    "This mailbox was removed from ohmail, so the scheduled send was not made. Nothing was deleted from the mail server. Connect the mailbox again to schedule it.",
    "scheduledMailboxRemoved",
  ],
  [
    "This install stopped organizing this mailbox, so the scheduled send was not made. Nothing was deleted from the mail server. Organize the mailbox again, or schedule it where it is organized now.",
    "scheduledOrganizerStopped",
  ],
  ["A prior send attempt under this schedule failed and was not delivered.", "scheduledFailedBefore"],
  ["This was not sent — the message never reached your mail server. Send it again.", "scheduledFailed"],
  ["This was not sent — your mail server did not answer in time. Send it again.", "scheduledTimeout"],
  [
    "This was not sent — the connection to your mail server could not be secured, so nothing left.",
    "scheduledNotSecured",
  ],
  ["This was not sent — your mail server refused the sign-in, so nothing left.", "scheduledLoginRefused"],
  ["This was not sent — your mail server could not be reached. Send it again.", "scheduledUnreachable"],
  ["This was not sent — your mail server is busy right now. Send it again.", "scheduledBusy"],
  [
    "This was not sent — the connection dropped before the whole message reached your mail server. Send it again.",
    "scheduledUploadDropped",
  ],
  [
    "This was not sent — your mail server refused it. Check the addresses and attachments.",
    "scheduledRefusedByServer",
  ],
  [
    "This mailbox is disconnected and cannot send. Reconnect it, or pick another sender.",
    "scheduledMailboxDisconnected",
  ],
  [
    "Sending is not set up for this mailbox: its outgoing (SMTP) server has not been settled. Receiving works. Set the outgoing server in Settings → Mailboxes.",
    "scheduledNoOutgoing",
  ],
  [
    "this mailbox is not signed in here, so nothing was fetched or sent — sign in again in Settings",
    "scheduledNotSignedIn",
  ],
  [
    "This mailbox's outgoing (SMTP) server is at an address that is not one this service will connect to. Check the server settings in Settings → Mailboxes.",
    "scheduledOutgoingAddress",
  ],
  [
    "This mailbox's incoming (IMAP) server is at an address that is not one this service will connect to. Check the server settings in Settings → Mailboxes.",
    "scheduledIncomingAddress",
  ],
  [
    "This mailbox's outgoing (SMTP) server's address is no longer on your own network, so ohmail will not send your password to it unencrypted.",
    "scheduledOutgoingElsewhere",
  ],
  [
    "This mailbox's incoming (IMAP) server's address is no longer on your own network, so ohmail will not send your password to it unencrypted.",
    "scheduledIncomingElsewhere",
  ],
]);

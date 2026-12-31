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
]);

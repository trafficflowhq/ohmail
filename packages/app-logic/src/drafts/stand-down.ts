// Stored drafts carry the original English handover sentences.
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
]);

/**
 * THE ONE ORDER of the notice slot. Lower stands in front. Taken from the simulation's table; the kinds
 * marked * are the shipped app's alone, placed beside their nearest drawn neighbour. The kinds the design's
 * table held for states the app says elsewhere (in Settings, at a mailbox's row, on a card of its own) are not
 * listed: a kind stands here while something feeds it. `trial` is kept for the last days of a trial.
 */
export const NOTICE_RANK = {
  signedOut: 0,
  ownerLost: 1, // *
  noMailbox: 5,
  offline: 10,
  hostQuiet: 11, // *
  mailServerDown: 12,
  reconnecting: 14,
  late: 15, // *
  mailboxPassword: 20,
  calendarSignIn: 21,
  calendarConnection: 21,
  mailboxSync: 22,
  notSent: 28,
  sentCopy: 29,
  unsaved: 30,
  notKept: 31, // *
  organizingStopped: 40,
  notOrganizing: 41,
  organizedElsewhere: 44,
  filingElsewhere: 46,
  gap: 47,
  filingStuck: 49,
  filingWaits: 50,
  payment: 70,
  grace: 71,
  trial: 72,
  sentPeople: 79, // *
  update: 80,
  away: 82,
  signInCopies: 84,
  demo: 87, // *
  sending: 89, // *
  behind: 90,
  firstSync: 91,
  filing: 92,
  mailLinks: 94, // *
} as const;
export type NoticeKind = keyof typeof NOTICE_RANK;

/**
 * WHY A NOTICE MAY STAND. ohmail says something nobody asked for in four cases, and three of them stand in the
 * slot:
 *
 * - `fault`: something failed that only the person can repair. It says what happened and what to do, and it
 *   stays until it is repaired or the person lets it go.
 * - `state`: a state changes what the person can do right now. It stands exactly as long as the state is true
 *   and goes with it, by itself; it never needs a press.
 * - `question`: only the person can answer. It is asked once, and each answer ends it for good.
 *
 * The fourth case, the answer to what the person just did, passes by itself and is the report's, or a row of a
 * `state` that ends with its moment (a letter that went). So there is no case for a success: a notice that only
 * says something went well, and waits for a press, is not written.
 */
export type NoticePurpose = "fault" | "state" | "question";

/**
 * What each case owes, for every kind of it: what ends it, and what a start of the app leaves of it. The slot
 * keeps nothing by itself, so what stands after a restart stands because its fact says so again. A notice has no
 * record of its own beside that fact: a mark kept "to tell later" is how a message comes back by itself.
 */
export const NOTICE_CASES = {
  fault: { ends: "repaired, or let go by the person", afterRestart: "stands while the fault stands" },
  state: { ends: "the state ending, by itself", afterRestart: "stands only if the state is still true" },
  question: { ends: "either answer", afterRestart: "asked until it was answered once" },
} as const satisfies Record<NoticePurpose, { ends: string; afterRestart: string }>;

/**
 * Each kind's case. Total: a kind added to the order above does not compile until it names its case here, and
 * `apps/webapp/test/frame/message-rule.test.tsx` holds the table.
 */
export const NOTICE_PURPOSE = {
  signedOut: "fault",
  ownerLost: "fault",
  noMailbox: "fault",
  offline: "state",
  hostQuiet: "state",
  mailServerDown: "fault",
  reconnecting: "state",
  late: "state",
  mailboxPassword: "fault",
  calendarSignIn: "fault",
  calendarConnection: "fault",
  mailboxSync: "fault",
  notSent: "fault",
  sentCopy: "fault",
  unsaved: "fault",
  notKept: "fault",
  organizingStopped: "fault",
  notOrganizing: "fault",
  organizedElsewhere: "state",
  filingElsewhere: "state",
  gap: "question",
  filingStuck: "fault",
  filingWaits: "state",
  payment: "fault",
  grace: "fault",
  trial: "state",
  sentPeople: "question",
  update: "question",
  away: "state",
  signInCopies: "fault",
  demo: "state",
  sending: "state",
  behind: "state",
  firstSync: "state",
  filing: "state",
  mailLinks: "question",
} as const satisfies Record<NoticeKind, NoticePurpose>;

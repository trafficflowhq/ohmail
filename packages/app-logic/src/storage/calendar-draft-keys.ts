export const CALENDAR_EVENT_DRAFT_PREFIX = "ohmail.ui.calendar.newEventDraft.";

const SOURCE = ":from-letter:";
const LEGACY_SOURCE = ":letter:";

export function calendarEventDraftKey(owner: string, sourceLetter?: string): string {
  const account = `${CALENDAR_EVENT_DRAFT_PREFIX}${owner}`;
  return sourceLetter === undefined ? account : `${account}${SOURCE}${encodeURIComponent(sourceLetter)}`;
}

export function legacyLetterEventDraftKey(owner: string, sourceLetter: string): string {
  return `${CALENDAR_EVENT_DRAFT_PREFIX}${owner}${LEGACY_SOURCE}${encodeURIComponent(sourceLetter)}`;
}

/** Both formats place the mailbox between the family prefix and the source delimiter. */
export function calendarEventDraftOwner(key: string): string | undefined {
  if (!key.startsWith(CALENDAR_EVENT_DRAFT_PREFIX)) return undefined;
  return key.slice(CALENDAR_EVENT_DRAFT_PREFIX.length).split(/:from-letter:|:letter:/, 1)[0];
}

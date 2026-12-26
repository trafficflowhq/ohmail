import { paletteNames } from "./palette-names.js";
/** Sparse account settings. Absence permits import, a null value explicitly restores the default. */
export const calendarDisplayDefaults = {
  opensIn: "agenda",
  weekStart: 0,
  weekends: true,
  showDeclined: true,
  zone: "",
  mailOffers: true,
  mailEvidenceOff: [] as string[],
  calendarMailboxesOff: [] as string[],
} as const;
export const calendarDefaults = {
  ...calendarDisplayDefaults,
  dayAgendaClosed: false,
  cal_alert: false,
  cal_invitation: true,
  cal_change: true,
  cal_answer: false,
  cal_found: false,
  cal_summary: false,
  summaryMinute: 420,
} as const;
export function calendarMember(name: string, restricted: boolean) {
  return (
    Object.hasOwn(calendarDefaults, name) &&
    (!restricted || (name !== "mailOffers" && name !== "mailEvidenceOff" && name !== "calendarMailboxesOff"))
  );
}
export const preferenceDefaults = {
  ...calendarDefaults,
  ohbox: true,
  screener: true,
  scheduled: true,
  pairing: true,
  subjectHeading: "head",
  mailboxChip: false,
  afterVerb: "advance",
  searchSort: "relevance",
  imageQuality: "medium",
  palette: "",
  layout: "classic",
  seedReview: "",
  newsNote: 0,
  receiptsNote: 0,
  organizingNotice: [] as string[],
  junkSweep: "",

  tagsEnabled: true,
  tagsOpen: false,
  foldersOpen: true,
  trashInSidebar: false,
  foldersShowAll: false,
  threadOrder: "bottom",
  folderPins: [] as string[],
  folderBranches: [] as string[],
} as const;
export type PreferenceMember = keyof typeof preferenceDefaults;
export type PreferenceValue = boolean | string | number | string[];
export interface PreferenceEntry {
  value: PreferenceValue | null;
  stamp: number;
}
export interface UiPreferences {
  version: 1;
  entries: Partial<Record<PreferenceMember, PreferenceEntry>>;
}
/** Optional on the boot answer so clients can still use hosts that predate shared display choices. */
export interface PreferenceProjection {
  uiPreferences?: UiPreferences;
}

export interface PreferenceOperation {
  member: PreferenceMember;
  mode: "seed" | "edit";
  action: "add" | "remove" | "set" | "reset" | "pin" | "unpin" | "expand" | "collapse";
  value?: PreferenceValue | string;
  /** Only an expired retry may need to compare with the last confirmed revision. */
  ifUnchanged?: number | null;
}
export const PREFERENCE_BYTES = 64 * 1024;
export const preferenceMembers = Object.keys(preferenceDefaults) as PreferenceMember[];
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
const idPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
function folderId(value: unknown): value is string {
  return typeof value === "string" && idPattern.test(value);
}
function noticeIdentity(value: string) {
  if (value.length > 4096) return false;
  try {
    const raw = JSON.parse(value);
    if (!Array.isArray(raw) || raw.length !== 3) return false;
    const [reason, all, ids] = raw;
    return (
      ["never_agreed", "handed_back", "stopped"].includes(reason) &&
      typeof all === "boolean" &&
      Array.isArray(ids) &&
      ids.length > 0 &&
      ids.every((id) => {
        if (typeof id !== "string") return false;
        const [box, event, ...extra] = id.split(":");
        return !extra.length && folderId(box) && (event === undefined || /^\d{1,16}$/.test(event));
      })
    );
  } catch {
    return false;
  }
}
function validValue(member: PreferenceMember, value: unknown): value is PreferenceValue {
  const allowed: Partial<Record<PreferenceMember, readonly unknown[]>> = {
    subjectHeading: ["head", "each"],
    afterVerb: ["advance", "stay", "close"],
    searchSort: ["relevance", "date_desc", "date_asc", "mailbox", "sender"],
    imageQuality: ["low", "medium", "high", "original"],
    layout: ["classic", "zero"],
    opensIn: ["agenda", "day", "week", "month", "year"],
    weekStart: [0, 5, 6],
    palette: paletteNames,
  };
  if (allowed[member]) return allowed[member]!.includes(value);
  if (member === "summaryMinute" || member === "newsNote" || member === "receiptsNote")
    return (
      typeof value === "number" &&
      Number.isSafeInteger(value) &&
      value >= 0 &&
      (member !== "summaryMinute" || value < 1440)
    );
  if (member === "zone") {
    if (typeof value !== "string" || value.length > 64 || !value) return false;
    try {
      new Intl.DateTimeFormat("en", { timeZone: value });
      return true;
    } catch {
      return false;
    }
  }
  if (member === "seedReview")
    return (
      typeof value === "string" &&
      (value === "1" || (value.length <= 32 && Number.isFinite(Date.parse(value))))
    );
  if (member === "junkSweep") {
    if (typeof value !== "string") return false;
    const [ids, count, ...rest] = value.split(":");
    return !rest.length && !!ids && ids.split(",").every(folderId) && !!count && /^\d{1,10}$/.test(count);
  }
  if (member === "mailEvidenceOff" || member === "organizingNotice")
    return (
      Array.isArray(value) &&
      value.length <= 100 &&
      value.every(
        (v) =>
          typeof v === "string" &&
          (member === "mailEvidenceOff" ? v === "data" || v === "calendar" : noticeIdentity(v)),
      ) &&
      new Set(value).size === value.length
    );
  if (member === "threadOrder") return value === "top" || value === "bottom";
  if (member === "calendarMailboxesOff" || member === "folderPins" || member === "folderBranches")
    return (
      Array.isArray(value) &&
      value.length <= 300 &&
      value.every(folderId) &&
      new Set(value).size === value.length
    );
  return typeof value === "boolean";
}
export function isPreferenceOperation(input: unknown): input is PreferenceOperation {
  if (!record(input) || typeof input.member !== "string" || !Object.hasOwn(preferenceDefaults, input.member))
    return false;
  const { mode, action, value } = input;
  const member = input.member as PreferenceMember;
  if (mode !== "edit" && mode !== "seed") return false;
  if (
    Object.hasOwn(input, "ifUnchanged") &&
    input.ifUnchanged !== null &&
    (typeof input.ifUnchanged !== "number" ||
      !Number.isSafeInteger(input.ifUnchanged) ||
      input.ifUnchanged < 0)
  )
    return false;
  if (Object.keys(input).some((k) => !["member", "mode", "action", "value", "ifUnchanged"].includes(k)))
    return false;
  if (action === "reset") return mode === "edit" && !Object.hasOwn(input, "value");
  if (action === "set")
    return (
      validValue(member, value) &&
      (!Array.isArray(value) ||
        mode === "seed" ||
        member === "mailEvidenceOff" ||
        member === "calendarMailboxesOff" ||
        member === "organizingNotice")
    );
  if (action === "add" || action === "remove")
    return (
      mode === "edit" &&
      (member === "mailEvidenceOff" || member === "calendarMailboxesOff" || member === "organizingNotice") &&
      validValue(member, [value])
    );
  if (mode !== "edit" || !folderId(value)) return false;
  return member === "folderPins"
    ? action === "pin" || action === "unpin"
    : member === "folderBranches" && (action === "expand" || action === "collapse");
}
export function preferenceValue(
  current: PreferenceEntry | undefined,
  op: PreferenceOperation,
): PreferenceValue | null {
  if (op.action === "reset") return null;
  if (op.action === "set") return op.value as PreferenceValue;
  const ids = new Set(Array.isArray(current?.value) ? current.value : []);
  if (op.action === "add" || op.action === "pin" || op.action === "expand") ids.add(op.value as string);
  else ids.delete(op.value as string);
  return op.member === "organizingNotice" ? [...ids].slice(-100) : [...ids];
}
export function isPreferenceDocument(raw: unknown): raw is { version: 1; entries: Record<string, unknown> } {
  return record(raw) && raw.version === 1 && record(raw.entries);
}
export function readUiPreferences(raw: unknown): UiPreferences {
  const result: UiPreferences = { version: 1, entries: {} };
  if (isPreferenceDocument(raw))
    for (const member of preferenceMembers) {
      const entry = raw.entries[member];
      if (
        record(entry) &&
        typeof entry.stamp === "number" &&
        Number.isSafeInteger(entry.stamp) &&
        entry.stamp >= 0 &&
        (entry.value === null || validValue(member, entry.value))
      )
        result.entries[member] = { value: entry.value, stamp: entry.stamp };
    }
  return result;
}

export function readCalendarPreferences(raw: unknown, restricted: boolean) {
  const doc = readUiPreferences(raw);
  for (const member of preferenceMembers) if (!calendarMember(member, restricted)) delete doc.entries[member];
  return doc;
}

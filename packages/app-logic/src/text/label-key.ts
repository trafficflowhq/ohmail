import { withoutNameBreaks } from "@trafficflow/core/sender-name";

// NFC is the key: two spellings that read alike are one name, and tell no mailbox apart.
export const labelKey = (value: string) => value.trim().normalize("NFC").replace(/\s+/gu, " ");

// A display name may hide a lookalike character that reads as nothing on screen. It goes before the
// key, so the two spellings count as one name and fall back. labelKey stays untouched: it also
// compares event titles and typed searches, where the character is data.
export const displayNameKey = (value: string) => labelKey(withoutNameBreaks(value));

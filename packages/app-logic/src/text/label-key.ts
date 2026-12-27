// NFC is the key: two spellings that read alike are one name, and tell no mailbox apart.
export const labelKey = (value: string) => value.trim().normalize("NFC").replace(/\s+/gu, " ");

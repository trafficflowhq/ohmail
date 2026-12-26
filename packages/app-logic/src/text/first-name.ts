/** The first word of a name. A name with no space, one written "Last, First", or a quoted mailbox stays whole. */
export function firstNameOf(name: string): string {
  const n = name.trim();
  if (n.includes(",") || !/\s/.test(n)) return n;
  /* A quoted mailbox stands for a sender with no name, like "Blue Team"@example.org: its words are its address. */
  if (n.startsWith('"') && n.includes('"@')) return n;
  return n.split(/\s+/)[0]!;
}

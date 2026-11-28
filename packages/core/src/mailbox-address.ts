/** Address grouping for Settings and its erase scope. Preserve stored whitespace. */
export function mailboxAddressKey(address: string): string {
  return address.toLowerCase();
}

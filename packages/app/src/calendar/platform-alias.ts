/** The canonical zone id the platform resolves a name to; undefined for one it does not know. */
export function platformAlias(name: string): string | undefined {
  try {
    return new Intl.DateTimeFormat("en", { timeZone: name }).resolvedOptions().timeZone;
  } catch {
    return undefined;
  }
}

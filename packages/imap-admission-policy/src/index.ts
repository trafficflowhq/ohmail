/**
 * How long a counter may go untouched before the next acquire treats it as stale and resets it.
 *
 * STRICTLY GREATER than `apps/api-vercel`'s `maxDuration = 60`, which is the longest any API-held
 * IMAP connection can live (the platform kills the invocation at that point, and the four
 * `DEFAULT_NET_TIMEOUTS` deadlines are all below it). A live connection therefore cannot have its
 * slot reclaimed underneath it by inactivity. The client waits longer than this window for attachment headers.
 */
export const IMAP_ADMISSION_WINDOW_MS = 90_000;

import type { FetchLike } from "./microsoft.js";

/**
 * How long a sign-in provider may take over one answer, its body included. Somebody looks at the page behind it, or a
 * mailbox waits for its turn. Past it the callers read a provider that cannot be asked: tried later, never a bad credential.
 */
const ANSWER_MS = 30_000;

/** Did the answer's body break off (the limit, a lost connection)? One that arrived whole and is not JSON is a SyntaxError. */
export const brokeOff = (err: unknown): boolean => (err as Error | null)?.name !== "SyntaxError";

/** {@link FetchLike} with an end: a provider that takes the connection and says nothing held its caller without one. */
export function askProvider(
  fetch: FetchLike,
  url: string,
  init: Parameters<FetchLike>[1],
): ReturnType<FetchLike> {
  return fetch(url, { ...init, signal: AbortSignal.timeout(ANSWER_MS) });
}

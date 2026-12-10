import { retryAfterMsOf } from "@ohmail/client-engine";
import { CONFIRM_ATTEMPTS, nextConfirmDelay } from "./confirm-schedule.js";

function waitForRetry(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal.addEventListener("abort", finish, { once: true });
  });
}

/** Read a mounted session again after a temporary service failure. */
export async function readSessionWithRetry(
  request: (path: string, init: { signal: AbortSignal }) => Promise<Response>,
  signal: AbortSignal,
): Promise<Response> {
  if (signal.aborted) throw signal.reason;
  let response = await request("/auth/session", { signal });
  for (let attempt = 1; attempt < CONFIRM_ATTEMPTS; attempt++) {
    if (response.status !== 502 && response.status !== 503 && response.status !== 504) break;
    if (signal.aborted) break;
    await waitForRetry(nextConfirmDelay(attempt, retryAfterMsOf(response)), signal);
    if (signal.aborted) break;
    response = await request("/auth/session", { signal });
  }
  return response;
}

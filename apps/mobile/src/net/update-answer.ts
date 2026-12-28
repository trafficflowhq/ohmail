/**
 * A SERVER SAID THIS APP IS TOO OLD FOR IT, OR THAT IT IS BEING UPDATED — one sink, one card. Every
 * authenticated request rides the paired session's transport, and any server may answer `426
 * client_too_old` or `503 server_updating` (`@ohmail/client-engine`'s `updateAnswerOf`: status AND code
 * together, so an edge's own 503 and a stray 426 stay the failures they were). The shell subscribes
 * here instead of meeting it one failed read at a time, and the gate puts one card over the mail
 * (`state/gate.ts`, `app/shell.tsx`). The `Response` is handed back whole: the act that was under way
 * meets the engine's own rule, and a queued act stays queued.
 *
 * `tooOld` stands until the app is updated (nothing in this process lifts it, and the process
 * restarts with the update); `serverUpdating` lifts on the next 2xx from the same server. A STANDALONE
 * phone has no server: the wrap sits beside the paired door's manager alone (`net/pairing.ts`) and
 * can never raise either, as the account wall cannot.
 */
import type { AppLifecycle } from "./drain-cadence";
import { sameOrigin } from "./request-base";

/** Which answer. WIRE WORDS, as the client engine's `updateAnswerOf` holds them (`test/update-answer.test.ts` holds the two equal). */
export type UpdateAnswer = "tooOld" | "serverUpdating";

/**
 * A MIRROR of `@ohmail/client-engine`'s `updateAnswerOf`, not an import: this file is not on the phone's list of
 * engine importers (`test/privacy.test.ts`), the way `access-lock.ts` mirrors the 402's constants. Status AND
 * code together; an edge's own 503 and a stray 426 are not answers.
 */
export function updateAnswerOf(status: number, code: unknown): UpdateAnswer | null {
  if (status === 426 && code === "client_too_old") return "tooOld";
  if (status === 503 && code === "server_updating") return "serverUpdating";
  return null;
}

/** What the card needs to know: which answer, and from which server (the origin its session is paired with). */
export interface UpdateAnswerFacts {
  answer: UpdateAnswer;
  origin: string;
}

let standing: UpdateAnswerFacts | null = null;
const watchers = new Set<(facts: UpdateAnswerFacts | null) => void>();

/** What the card is showing, or `null` while the app is the app. */
export function updateAnswer(): UpdateAnswerFacts | null {
  return standing;
}

/** Subscribe to the slot. Returns the unsubscribe; every subscriber is told. */
export function onUpdateAnswer(watch: (facts: UpdateAnswerFacts | null) => void): () => void {
  watchers.add(watch);
  return () => { watchers.delete(watch); };
}

function tell(): void {
  for (const watch of [...watchers]) {
    // A watcher that throws must not stop the others hearing, nor replace the answer with its own failure.
    try { watch(standing); } catch { /* the slot is set either way */ }
  }
}

/** Put the card up. "Too old" is the sterner sentence and is never replaced by "being updated". */
export function raiseUpdateAnswer(facts: UpdateAnswerFacts): void {
  if (standing !== null && standing.origin === facts.origin) {
    if (standing.answer === facts.answer) return;
    if (standing.answer === "tooOld") return;
  }
  standing = facts;
  tell();
}

/** The same server answered: a "being updated" card has done its work. Nothing else is lifted. */
export function lowerServerUpdating(origin: string): void {
  if (standing === null || standing.answer !== "serverUpdating" || standing.origin !== origin) return;
  standing = null;
  tell();
}

/**
 * Take the card down. The ONE caller is the connection layer, at the moment a session is established: a
 * pairing, a switch or a reconnect is a different server's turn to be judged (the wall's own rule).
 */
export function clearUpdateAnswer(): void {
  if (standing === null) return;
  standing = null;
  tell();
}

/** Tests only: forget the slot AND every watcher, so one case cannot see another's. */
export function resetUpdateAnswerForTests(): void {
  standing = null;
  watchers.clear();
}

/* ── the wrap ─────────────────────────────────────────────────────────────────────────────── */

/** The loose-init fetch shape this app's transports all have (`net/bearer.ts#FetchLike`). */
type FetchLike = (url: string, init?: unknown) => Promise<Response>;

/**
 * Wrap a paired session's transport so a 426 or a 503 with our envelope raises the card once, for the whole
 * app, and a 2xx lifts a "being updated" one. Only the server's own origin is judged: a staged upload's
 * grant goes elsewhere. The body of one of the two statuses is READ AND REBUILT rather than cloned, which is
 * React Native's shape (`access-lock.ts#withAccessLock`): this runtime's `Response` has no `body`, so a
 * copy arrives EMPTY. An ordinary answer is never read. A read that throws says NOTHING.
 */
export function withUpdateAnswer(inner: FetchLike, origin: string, current = () => true): FetchLike {
  // Counts 2xx seen on this transport, in the order they arrived. A "being updated" body read AFTER a
  // later answer is stale (the server has moved on); "too old" keeps precedence over any 2xx.
  let recovered = 0;
  return async (url, init) => {
    const signal = (init as RequestInit | undefined)?.signal;
    const mayPublish = () => signal?.aborted !== true && current();
    const res = await inner(url, init);
    if (!sameOrigin(url, origin) || !mayPublish()) return res;
    if (res.ok) {
      recovered += 1;
      lowerServerUpdating(origin);
      return res;
    }
    if (res.status !== 426 && res.status !== 503) return res;
    const seenBeforeBody = recovered;
    let text: string;
    try {
      text = await res.text();
    } catch {
      return res;
    }
    let code: unknown;
    try {
      code = (JSON.parse(text) as { error?: { code?: unknown } } | null)?.error?.code;
    } catch {
      code = undefined;
    }
    const answer = updateAnswerOf(res.status, code);
    const stillCurrent = answer === "serverUpdating" ? recovered === seenBeforeBody : true;
    if (answer !== null && stillCurrent && mayPublish()) raiseUpdateAnswer({ answer, origin });
    return new Response(text, { status: res.status, statusText: res.statusText, headers: res.headers });
  };
}


const RECOVERY_FIRST_MS = 2_000;
const RECOVERY_MAX_MS = 30_000;

/** The page is unmounted during an update. Keep one bounded native identity check at a time. */
export function keepCheckingUpdate(
  lifecycle: AppLifecycle,
  stands: () => boolean,
  check: () => Promise<unknown>,
) {
  let wait = RECOVERY_FIRST_MS;
  let scheduled: ReturnType<typeof setTimeout> | undefined;
  let checking = false;
  let stopped = false;
  /* THE WAIT'S OWN START STAMP, on both clocks: the background clears the timer, not the time already
     waited, so a return meets the wait where it stood and a long one is due at once. */
  let stampDate: number | null = null;
  let stampPerf: number | null = null;

  const elapsed = (): number => stampDate === null || stampPerf === null
    ? 0
    : Math.max(0, Math.max(Date.now() - stampDate, performance.now() - stampPerf));
  const clear = () => {
    clearTimeout(scheduled);
    scheduled = undefined;
  };
  const active = () => !stopped && stands() && lifecycle.now() === "active";
  const schedule = () => {
    if (checking) return;
    if (!stands()) {
      clear();
      stampDate = null;
      stampPerf = null;
      wait = RECOVERY_FIRST_MS;
      return;
    }
    stampDate ??= Date.now();
    stampPerf ??= performance.now();
    if (!active()) {
      clear();
      return;
    }
    if (scheduled === undefined) {
      scheduled = setTimeout(() => {
        scheduled = undefined;
        retry();
      }, Math.max(0, wait - elapsed()));
    }
  };
  function retry() {
    if (checking || !active()) return;
    clear();
    stampDate = null;
    stampPerf = null;
    checking = true;
    void check().catch(() => undefined).finally(() => {
      checking = false;
      if (stands()) wait = Math.min(wait * 2, RECOVERY_MAX_MS);
      schedule();
    });
  }
  const offUpdate = onUpdateAnswer(schedule);
  const offLifecycle = lifecycle.subscribe(schedule);
  schedule();
  return {
    retry,
    stop: () => {
      stopped = true;
      clear();
      offUpdate();
      offLifecycle();
    },
  };
}

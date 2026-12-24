import type { EngineMutation } from "@ohmail/wire";
import type { StorageDoor } from "./durable.js";
import {
  armRoutingIntent,
  confirmScreenMove,
  disarmRoutingIntent,
  routingSubject,
  takeRoutingIntents,
  type AnyRoutingIntent,
  type JarIntent,
  type ScreenIntent,
} from "./routing-intents.js";

/**
 * A ROUTING PRESS, HELD OPEN. Move, File and Junk file mail through a screening plan — a rule
 * written or retargeted, and a capped pass over mail already filed — and no rule mutation has a
 * wire inverse, so the press had no way back. It is now TWO HALVES: the mail moves at once
 * through the ordinary `move` (the engine builds that reversal, `undo.ts`), and the ROUTING is a
 * DELAYED COMMIT held here. The press lands in a journal before the timer, Undo drops it, the
 * window's close sends it exactly as it was sent before, and a launch after a kill finishes what
 * the window started — the delete key's answer and the Screener's, one verb over. The window
 * length is the caller's `UNDO_MS`: ONE constant, never a second number.
 */

/**
 * THE PLAN IS RE-READ AT THE COMMIT, NEVER REPLAYED FROM THE RECORD — `routing-intents.ts` says
 * why (a journalled `rule_create` mints a second row under a second key). It also makes the
 * window honest about a mirror that moved underneath it: a sender another device has already
 * ruled re-plans to nothing and the window says so, rather than writing a duplicate rule because
 * that is what the press decided eight seconds ago.
 */

/**
 * ONE TAB OWNS AN OPEN WINDOW, and a tab about to replay ASKS first. The journal is per ORIGIN,
 * so a second tab's boot otherwise finds a press the FIRST tab is still counting down, commits
 * it, and the first tab's Undo then reports "Undone" over a rule that has been written — measured
 * for the Screener's own window and the same here. Structural, so no package imports an app: the
 * webapp passes its coordinator on a channel of its own, and a surface with one window
 * (the phone, the desktop) passes nothing and means it.
 */
export interface TabWindows {
  serve: (open: () => Array<{ id: string; at: number }>) => void;
  claim: (rows: Array<{ id: string; at: number }>) => void;
  release: (ids: string[]) => void;
  ask: () => Promise<void>;
  elsewhere: (nowMs: number, windowMs: number) => ReadonlySet<string>;
  resolved: () => ReadonlySet<string>;
}

/**
 * What the window answered. `held` is the one thing a surface reads BEYOND the class:
 * `UNDO_CLASS.routing_plan` says an undo is offerable at all, and this says whether THIS press
 * can honour one. A jar that refused the record commits at once — the window is only reversible
 * because nothing has been sent, and what made postponing safe was the record.
 */
export interface RoutingOpen {
  held: boolean;
  superseded: boolean;
}

export interface RoutingWindowDeps<I extends JarIntent = AnyRoutingIntent> {
  /** The jar. REQUIRED: a defaulted door is how a surface silently stops keeping records. */
  door: StorageDoor;
  /** The journal key — owner-scoped by the caller, whose account rule this is. */
  key: string;
  /** The undo window — the caller's ONE constant (`UNDO_MS`), never a second number. */
  windowMs: number;
  /**
   * THE ROUTING HALF, RE-PLANNED FROM THE MIRROR at the moment of commit. Empty is a real
   * answer — the rule is already standing, or the sender has moved past this press — and the
   * caller says so rather than dispatching nothing in silence.
   */
  plan: (intent: I) => readonly EngineMutation[];
  /** What the routing half is committed THROUGH. The surface's own filing dispatch. */
  dispatch: (mutations: readonly EngineMutation[], intent: I) => Promise<void>;
  /** Rejoin a restored move before reading the rules for its sender. */
  recoverMove?: (intent: ScreenIntent) => Promise<boolean>;
  moveRefused?: (intent: ScreenIntent) => void;
  /** The cross-tab coordinator, where there is more than one window. */
  windows?: TabWindows | undefined;
  /** Called whenever the open set changes, with the intents still held. */
  onPending?: (open: readonly I[]) => void;
  /**
   * THE PRESS THIS ONE REPLACED, at the moment the prior entry is disarmed and removed — before the
   * replacement's own record is attempted. The holder of the prior press learns here that it was
   * replaced, whatever the replacement's record then does (a lost record must not un-replace it).
   */
  onSuperseded?: (prior: I) => void;
  /** Epoch ms. Injected so the TTL and the resume are testable without a fake clock. */
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (h: ReturnType<typeof setTimeout>) => void;
}

export interface RoutingWindow<I extends JarIntent = AnyRoutingIntent> {
  /** One press. Opens a window, or commits at once when the jar refused the record. */
  open: (intent: I, moveConfirmed?: Promise<boolean>) => RoutingOpen;
  /** Take the press on this subject back. `true` ONLY when a window was open. */
  undo: (subject: string, pressId?: string) => boolean;
  /** Narrow the displayed rows once this press's own filing replies arrive. */
  retainMessages: (subject: string, pressId: string, ids: ReadonlySet<string>) => void;
  /**
   * THE OFFER'S CLOCK. Re-arm this subject's close at the full window from now — the moment its
   * Undo reaches the screen — so the offer a person can press and the window end together. `false`
   * where nothing is open: the press has already been sent. A `pressId` names the press the offer
   * means: a mismatch is refused BEFORE anything is disarmed, so a stale offer never re-arms the
   * window of the newer decision that replaced it.
   */
  restart: (subject: string, pressId?: string) => boolean;
  /** Commit every open window now, without waiting. Unmount, `pagehide`, sign-out. */
  flush: () => void;
  /** The intents a window is open over. */
  pending: () => readonly I[];
  /**
   * BOOT. Commits what elapsed while the app was closed, RESUMES what did not with the time it
   * has left, hands back what died of age so the caller can say so, and SKIPS what another tab
   * is holding or has already resolved. Once per mount.
   */
  replay: (nowMs: number) => Promise<{
    committed: I[];
    resumed: I[];
    expired: I[];
    elsewhere: I[];
  }>;
}

export function createRoutingWindow<I extends JarIntent = AnyRoutingIntent>(deps: RoutingWindowDeps<I>): RoutingWindow<I> {
  const arm = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const disarm = deps.clearTimer ?? ((h) => clearTimeout(h));
  const clock = deps.now ?? (() => Date.now());

  /** One entry per OPEN press, by subject. */
  const open = new Map<string, { intent: I; timer: ReturnType<typeof setTimeout> }>();

  const publish = (): void => { deps.onPending?.([...open.values()].map((e) => e.intent)); };

  deps.windows?.serve(() => [...open.values()].map((e) => ({ id: e.intent.id, at: e.intent.at })));

  /**
   * SEND IT. The journal row is cleared only once the dispatch has SETTLED, never before it
   * leaves: the engine persists a verb to its outbox ahead of the wire, so between here and that
   * write this journal is the only durable copy of the press.
   */
  const commit = (intent: I): void => {
    const done = (): void => {
      disarmRoutingIntent(deps.door, deps.key, intent.id);
      /* AND NO OTHER TAB MAY REPLAY IT — resolved means resolved, whichever tab boots next. */
      deps.windows?.release([intent.id]);
    };
    let mutations: readonly EngineMutation[];
    try {
      mutations = deps.plan(intent);
    } catch {
      /* A PLANNER THAT THREW IS NOT A PRESS THAT HAPPENED. The record stands for the next
         launch rather than being consumed by a read that could not be made. */
      return;
    }
    void deps.dispatch(mutations, intent).then(done, done);
  };

  // The Undo deadline can pass before reconnect. A newer press still replaces this decision.
  const waiting = new Map<string, { id: string; accepted: Promise<boolean> }>();
  const follow = (intent: ScreenIntent, accepted: Promise<boolean>): void => {
    const subject = routingSubject(intent);
    const move = { id: intent.id, accepted };
    waiting.set(subject, move);
    void accepted.then((ok) => {
      if (waiting.get(subject) !== move) return;
      if (ok) confirmScreenMove(deps.door, deps.key, intent.id);
      else disarmRoutingIntent(deps.door, deps.key, intent.id);
    });
  };
  const send = (intent: I): void => {
    const subject = routingSubject(intent);
    const move = waiting.get(subject);
    if (intent.v !== 2 || !move || move.id !== intent.id) return commit(intent);
    void move.accepted.then((ok) => {
      if (waiting.get(subject) !== move) return;
      waiting.delete(subject);
      if (ok) commit(intent);
      else {
        deps.windows?.release([intent.id]);
        deps.moveRefused?.(intent);
      }
    });
  };

  const close = (subject: string): void => {
    const entry = open.get(subject);
    if (!entry) return;
    disarm(entry.timer);
    open.delete(subject);
    publish();
    send(entry.intent);
  };

  const hold = (intent: I, ms: number): void => {
    const timer = arm(() => close(routingSubject(intent)), ms);
    open.set(routingSubject(intent), { intent, timer });
    deps.windows?.claim([{ id: intent.id, at: intent.at }]);
    publish();
  };

  return {
    open(intent, moveConfirmed) {
      const subject = routingSubject(intent);
      /* THE EARLIER PRESS ON THIS SUBJECT IS DROPPED, TIMER AND ROW TOGETHER — not committed.
         Committing it would write the rule the reader has just replaced and then the later one
         over the top: two rules on the wire for one change of mind. The mail the earlier press
         moved is NOT moved back: mail a press did not name never moves, and the later press
         moved what it named itself. */
      waiting.delete(subject);
      const prior = open.get(subject);
      if (prior) {
        disarm(prior.timer);
        open.delete(subject);
        deps.windows?.release([prior.intent.id]);
        /* The prior is observed HERE — disarmed and removed, before the replacement's own record is
           attempted — so the holder learns it was replaced even if that record is then lost. */
        deps.onSuperseded?.(prior.intent);
      }
      const journal = intent.v === 2 && moveConfirmed ? { ...intent, movePending: true as const, moveKey: intent.id } : intent;
      const written = armRoutingIntent(deps.door, deps.key, journal);
      if (intent.v === 2 && moveConfirmed) follow(intent, moveConfirmed);
      if (written === "lost") {
        /* A REFUSED JAR TAKES THE UNDO AWAY, NOT THE ROUTING. With no record a kill inside the
           window loses a change the toast has already reported — the very defect the journal
           closes, arriving through a private window instead of through a crash. */
        publish();
        send(intent);
        return { held: false, superseded: prior != null };
      }
      hold(intent, deps.windowMs);
      return { held: true, superseded: prior != null };
    },

    /**
     * NOTHING HELD IS NOT AN UNDO. `false` where no window was open, so a late press cannot be
     * reported as having taken something back. The journal row goes in the SAME synchronous act
     * as the timer, or the next boot would re-commit a press the reader had just reversed.
     */
    undo(subject, pressId) {
      const entry = open.get(subject);
      if (!entry || (pressId !== undefined && entry.intent.id !== pressId)) return false;
      disarm(entry.timer);
      open.delete(subject);
      waiting.delete(subject);
      disarmRoutingIntent(deps.door, deps.key, entry.intent.id);
      deps.windows?.release([entry.intent.id]);
      publish();
      return true;
    },

    retainMessages(subject, pressId, ids) {
      const entry = open.get(subject);
      if (!entry || entry.intent.id !== pressId) return;
      const messageIds = entry.intent.messageIds.filter((id) => ids.has(id));
      if (messageIds.length === entry.intent.messageIds.length) return;
      entry.intent = { ...entry.intent, messageIds };
      publish();
    },

    restart(subject, pressId) {
      const entry = open.get(subject);
      if (!entry) return false;
      /* A stale offer names a press the window no longer holds: refuse BEFORE disarming, so the
         newer decision that replaced it keeps its own clock untouched. */
      if (pressId !== undefined && entry.intent.id !== pressId) return false;
      disarm(entry.timer);
      entry.timer = arm(() => close(subject), deps.windowMs);
      return true;
    },

    flush() {
      const entries = [...open.values()];
      open.clear();
      for (const e of entries) disarm(e.timer);
      publish();
      for (const e of entries) send(e.intent);
    },

    pending() { return [...open.values()].map((e) => e.intent); },

    async replay(nowMs) {
      /* ASK BEFORE ACTING. A claim broadcast after the fact cannot reach a tab that was not yet
         open, so the question comes first and the answer is waited for. With no coordinator
         there is nobody to ask and no await: the commit starts inside this call, before the
         caller's next paint, so a surface replaying at launch never shows the old place first. */
      if (deps.windows) await deps.windows.ask();
      /* A jar holds only rows this surface wrote, so its rows are this window's `I`. */
      const taken = takeRoutingIntents(deps.door, deps.key, nowMs);
      const live = taken.live as I[];
      const expired = taken.expired as I[];
      const committed: I[] = [];
      const resumed: I[] = [];
      const foreign: I[] = [];
      const heldElsewhere = deps.windows?.elsewhere(nowMs, deps.windowMs) ?? new Set<string>();
      const settledElsewhere = deps.windows?.resolved() ?? new Set<string>();
      for (const intent of live) {
        /* Already open in THIS session — a second replay, or a press made since the read. */
        if (open.has(routingSubject(intent)) || waiting.has(routingSubject(intent))) continue;
        if (heldElsewhere.has(intent.id) || settledElsewhere.has(intent.id)) {
          foreign.push(intent);
          continue;
        }
        if (intent.v === 2 && intent.movePending) {
          follow(intent, deps.recoverMove?.(intent) ?? Promise.resolve(false));
        }
        if (nowMs - intent.at >= deps.windowMs) committed.push(intent);
        else resumed.push(intent);
      }
      for (const intent of committed) send(intent);
      /* AND THE WINDOW RESUMES WITH WHAT IT HAS LEFT, rather than restarting: the reader pressed
         at `at`, and a fresh full window would extend an offer they have already half spent. */
      for (const intent of resumed) hold(intent, Math.max(0, deps.windowMs - (nowMs - intent.at)));
      return { committed, resumed, expired, elsewhere: foreign };
    },
  };
}

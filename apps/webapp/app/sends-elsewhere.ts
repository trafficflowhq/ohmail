/**
 * A SEND WAITING IN ANOTHER TAB GOES BEFORE THIS TAB SIGNS OUT. Each tab's send machine holds its own sends; a
 * sign-out pressed in one tab used to hold only its own (`sendsGoFirst`), and every other tab of the account left at
 * its post with the letter inside its undo window, which the wipe then took unsent. So every tab showing the
 * account stands on one channel per account, and the signing tab ASKS there at its press: does a send wait in any
 * tab? A tab whose send waits answers at once and is told to send it now; the sign-out goes on once each has said
 * it is done. What a tab said before the press is never trusted: its word may still be on its way, so the signing
 * tab waits a short while ({@link SENDS_ELSEWHERE_ASK_MS}) for answers, and with none it goes on after that while.
 * A tab that hears the question holds it open, and a send pressed there meanwhile is said and sent at once.
 *
 * Bounded as the own tab's hold is ({@link SENDS_GO_FIRST_MS}): a tab that never answers (it crashed while a send
 * waited, or its send cannot go now) holds the press no longer than that. Where there is no `BroadcastChannel` no
 * tab hears another, and each tab holds only its own sends, as before; a tab that does not stand for the account
 * (no mailbox shows it) asks nothing.
 */
import {
  SENDS_GO_FIRST_MS,
  sendsGoFirst,
  sendBlocksSignOut,
  subscribeSendWaits,
} from "@ohmail/app-logic/doors/app-update";
import { thisTabName } from "./signed-out-signal";

type Wire =
  | { t: "waits"; from: string; waits: boolean }
  | { t: "ask"; from: string; ask: string }
  | { t: "send-now"; from: string; ask: string }
  | { t: "sent"; from: string; ask: string };

const isWire = (m: unknown): m is Wire =>
  typeof m === "object" && m !== null && typeof (m as Wire).from === "string"
  && ["waits", "ask", "send-now", "sent"].includes((m as Wire).t);

/** The channel, per account like the sign-out's own post. */
export const SENDS_ELSEWHERE = "ohmail.sends-elsewhere";
const channelOf = (owner: string): string => `${SENDS_ELSEWHERE}.${owner}`;

/** How long a sign-out waits for another tab of the account to answer that a send waits in it. */
export const SENDS_ELSEWHERE_ASK_MS = 400;

/** Per standing tab: the account it stands for. */
const stands = new Map<string, string>();

function open(owner: string): BroadcastChannel | null {
  if (typeof BroadcastChannel === "undefined") return null;
  try {
    return new BroadcastChannel(channelOf(owner));
  } catch {
    return null;
  }
}

function say(bus: BroadcastChannel, m: Wire): void {
  try {
    bus.postMessage(m);
  } catch {
    /* a closed channel: the tab is leaving */
  }
}

/** This tab's own sends, as the one send machine's relay reports them (`app-update`). */
export interface TabSends {
  readonly waits: () => boolean;
  readonly subscribe: (tell: (waits: boolean) => void) => () => void;
  /** Every waiting send handed to the server, bounded; never throws. */
  readonly sendNow: () => Promise<boolean>;
}

const OWN_SENDS: TabSends = { waits: sendBlocksSignOut, subscribe: subscribeSendWaits, sendNow: () => sendsGoFirst() };

/**
 * This tab stands for `owner` on the channel until the returned call: it answers another tab's sign-out question,
 * sends what waits at its ask, and while a question is open says and sends a new send at once. `tab` and `sends`:
 * a test's second tab in one document.
 */
export function standForSends(owner: string, tab: string = thisTabName(), sends: TabSends = OWN_SENDS): () => void {
  const bus = open(owner);
  if (bus === null) return () => undefined;
  stands.set(tab, owner);
  /* The sign-out questions heard and still open, each for as long as its asker can wait. */
  const asks = new Map<string, ReturnType<typeof setTimeout>>();
  /* One send-now after another: a send pressed while one runs is sent by the next. */
  let going: Promise<void> = Promise.resolve();
  const sendNowFor = (ask: string): void => {
    going = going.then(async () => {
      const drained = sends.waits() ? await sends.sendNow().catch(() => false) : true;
      if (drained) say(bus, { t: "sent", from: tab, ask });
    });
  };
  bus.onmessage = (e: MessageEvent) => {
    const m: unknown = e.data;
    if (!isWire(m) || m.from === tab) return;
    if (m.t === "ask") {
      if (!asks.has(m.ask)) asks.set(m.ask, setTimeout(() => asks.delete(m.ask), SENDS_GO_FIRST_MS));
      if (sends.waits()) say(bus, { t: "waits", from: tab, waits: true });
    } else if (m.t === "send-now") {
      sendNowFor(m.ask);
    }
  };
  let said = false;
  const tell = (waits: boolean): void => {
    const began = waits && !said;
    said = waits;
    say(bus, { t: "waits", from: tab, waits });
    /* A send pressed while a sign-out asks goes at once: the asker may not wait to tell it to. */
    if (began) for (const ask of asks.keys()) sendNowFor(ask);
  };
  const stop = sends.subscribe(tell);
  /* A tab closed while its send waits leaves no waiting behind it. */
  const leave = (): void => tell(false);
  if (typeof window !== "undefined") window.addEventListener("pagehide", leave);
  return () => {
    stop();
    if (typeof window !== "undefined") window.removeEventListener("pagehide", leave);
    for (const timer of asks.values()) clearTimeout(timer);
    asks.clear();
    if (sends.waits()) say(bus, { t: "waits", from: tab, waits: false });
    if (stands.get(tab) === owner) stands.delete(tab);
    bus.close();
  };
}

/**
 * Asks every other tab of `owner` whether a send waits in it, and tells each that answers to send it now. Answered
 * after {@link SENDS_ELSEWHERE_ASK_MS} when no tab said a send waits, else when each that did has said it is done
 * or at the ceiling with a negative answer. `null`, with nothing asked, where this tab does not
 * stand for `owner` or no tab can hear it: the caller then has nothing to await. Never throws.
 */
export function sendsElsewhereGoFirst(
  owner: string,
  tab: string = thisTabName(),
  askMs = SENDS_ELSEWHERE_ASK_MS,
  ceilingMs = SENDS_GO_FIRST_MS,
): Promise<boolean> | null {
  if (stands.get(tab) !== owner) return null;
  const bus = open(owner);
  if (bus === null) return null;
  const ask = `${tab}.${Date.now().toString(36)}.${Math.random().toString(36).slice(2)}`;
  const owed = new Set<string>();
  let asking = true;
  const timers: ReturnType<typeof setTimeout>[] = [];
  return new Promise<boolean>((done) => {
    const settle = (from: string): void => {
      owed.delete(from);
      if (!asking && owed.size === 0) done(true);
    };
    bus.onmessage = (e: MessageEvent) => {
      const m: unknown = e.data;
      if (!isWire(m) || m.from === tab) return;
      if (m.t === "waits" && m.waits) {
        owed.add(m.from);
        say(bus, { t: "send-now", from: tab, ask });
      } else if (m.t === "sent" && m.ask === ask) {
        settle(m.from);
      }
    };
    timers.push(setTimeout(() => {
      asking = false;
      if (owed.size === 0) done(true);
    }, askMs));
    timers.push(setTimeout(() => done(false), Math.max(askMs, ceilingMs)));
    say(bus, { t: "ask", from: tab, ask });
  }).finally(() => {
    for (const timer of timers) clearTimeout(timer);
    bus.close();
  });
}

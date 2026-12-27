"use client";

/**
 * THE SCREENER'S PRESSES, AND WHOSE THEY ARE. A press stands on disk from the moment it is made until its Undo takes
 * it off or the engine has it. While it stands it belongs to one tab, which holds a lock of that name for as long as
 * it lives; every other tab hides the senders and waits for the lock. The tab that gets it writes itself in as the
 * holder and carries the press out. No clock is asked: a frozen tab keeps its lock, and its Undo.
 */

import { durableRemove, durableSet, type DurableWrite } from "../storage/durable.js";
import { scopeSuffix, type StorageScope } from "../storage/scope.js";
import { createPressOwner, type PressLocks, type PressOwner } from "./press-owner.js";
import {
  earlierIntents,
  INTENT_EXPIRED_CLASS,
  INTENT_TTL_MS,
  screenerIntentsKey,
  type ScreenerIntent,
} from "./screener-intents.js";
import {
  cancelPress,
  handOff,
  pressesOf,
  replaceRow,
  writePress,
  type PressRow,
  type ScreenerPress,
} from "./screener-presses.js";

/** `crypto.randomUUID` is there on secure pages alone; a server on the home network may not be one. */
export const newId = (): string =>
  typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : [...crypto.getRandomValues(new Uint8Array(16))]
        .map((b, i) => (i === 6 ? (b & 15) | 64 : i === 8 ? (b & 63) | 128 : b).toString(16).padStart(2, "0"))
        .join("")
        .replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-");

/** One decision this tab took over from a tab that is gone, or from a version before the record by press. */
export interface InheritedRow extends PressRow {
  readonly press: string;
}

/** Past this age an entry of the earlier journal has no tab counting down on it: its Undo stood for eight seconds. */
const EARLIER_SETTLED_MS = 2 * 60_000;
/** How soon what the disk refused is tried again, and an orphan's lock that was refused is asked for again. */
const AGAIN_MS = 5_000;

export interface PressJournal {
  /** Write one press whole; `press` names it from then on. */
  arm(rows: readonly PressRow[]): { press: string; written: DurableWrite };
  /** A decision is the engine's now, was refused, or was taken back alone. */
  handOff(press: string, id: string): DurableWrite;
  /** Its letters have changed while its Undo stands. */
  replace(press: string, row: PressRow): void;
  /** Undo over the whole press. Anything but `stored` means it still stands on disk. */
  cancel(press: string): DurableWrite;
  /** The senders other tabs are deciding, and those of the earlier journal that is not settled yet. */
  elsewhere(): readonly ScreenerIntent["from"][];
  /** Let go of what this tab holds: whatever is still on disk goes to the next tab that asks. */
  close(): void;
}

export interface PressJournalDoors {
  scope: StorageScope;
  locks: PressLocks | null;
  now: () => number;
  /** What {@link PressJournal.elsewhere} answers may have changed. */
  onChange: () => void;
  onInherited: (rows: readonly InheritedRow[]) => void;
  onExpired: (rows: readonly ScreenerIntent[]) => void;
  /** This tab's lock was refused after it had promised an Undo: the promise ends here. */
  onUnheld: () => void;
}

export const openPressJournal = (doors: PressJournalDoors): PressJournal => new Journal(doors);

type Timer = ReturnType<typeof setTimeout>;

class Journal implements PressJournal {
  private readonly earlierKey: string;
  private readonly owner: PressOwner | null;
  /** This tab, in the records it writes. */
  private readonly name: string;
  private foreign: ScreenerPress[] = [];
  private earlier: ScreenerIntent[];
  private earlierTimer: Timer | null = null;
  /** What was to leave the disk and did not: an Undo, or a decision that is done. Tried until it goes. */
  private readonly owed = new Map<string, () => DurableWrite>();
  private again: Timer | null = null;
  private closed = false;
  /** This tab's own lock was refused: nobody could tell that it lives, so it promises no Undo and takes nothing over. */
  private unsure = false;
  private left = (): void => {};
  /** Settles when this tab lets go. */
  private readonly whenLeft = new Promise<void>((done) => {
    this.left = done;
  });

  constructor(private readonly o: PressJournalDoors) {
    const { scope, locks } = o;
    this.earlierKey = screenerIntentsKey(scope);
    this.owner =
      locks === null
        ? null
        : createPressOwner({ locks, scope, id: newId(), takeOver: (gone) => this.takeOver(gone) });
    this.name = this.owner?.name ?? `${scopeSuffix(scope)}.${newId()}`;
    this.earlier = earlierIntents(scope);
    globalThis.addEventListener("storage", this.heard);
    if (this.owner === null) this.inherit(null);
    else {
      this.look();
      void this.owner.held.then((held) => {
        if (held || this.closed) return;
        this.unsure = true;
        o.onUnheld();
      });
    }
    if (this.earlier.length > 0) this.askEarlier();
  }

  arm(rows: readonly PressRow[]): { press: string; written: DurableWrite } {
    const press = newId();
    if (this.unsure) return { press, written: "lost" };
    const { now, scope } = this.o;
    return { press, written: writePress({ v: 2, press, owner: this.name, at: now(), rows }, scope) };
  }

  handOff(press: string, id: string): DurableWrite {
    return this.off(`${press} ${id}`, () => handOff(press, id, this.o.scope));
  }

  replace(press: string, row: PressRow): void {
    replaceRow(press, row, this.o.scope);
  }

  cancel(press: string): DurableWrite {
    return this.off(press, () => cancelPress(press, this.o.scope));
  }

  elsewhere(): readonly ScreenerIntent["from"][] {
    return [
      ...this.foreign.flatMap((p) => p.rows.map((r) => r.intent.from)),
      ...this.earlier.map((r) => r.from),
    ];
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.earlierTimer !== null) clearTimeout(this.earlierTimer);
    if (this.again !== null) clearTimeout(this.again);
    for (const go of this.owed.values()) go();
    globalThis.removeEventListener("storage", this.heard);
    this.owner?.dispose();
    this.left();
  }

  private expired(at: number): boolean {
    return this.o.now() - at > INTENT_TTL_MS;
  }

  private sayExpired(rows: readonly ScreenerIntent[]): void {
    if (rows.length === 0) return;
    console.warn("ohmail: screener intents expired", { class: INTENT_EXPIRED_CLASS, count: rows.length });
    this.o.onExpired(rows);
  }

  /** Where the storage would not take the new name, the lock itself keeps the next tab off while this one lives. */
  private takeOver(gone: string): Promise<void> {
    return this.closed || this.unsure || this.inherit(gone) ? Promise.resolve() : this.whenLeft;
  }

  /** Everything the tab `from` left (null: every tab but this one), as this tab's own. False where the disk still names it. */
  private inherit(from: string | null): boolean {
    const { scope } = this.o;
    const rows: InheritedRow[] = [];
    const late: ScreenerIntent[] = [];
    let named = true;
    for (const p of pressesOf(scope)) {
      if (from === null ? p.owner === this.name : p.owner !== from) continue;
      if (this.expired(p.at)) {
        cancelPress(p.press, scope);
        late.push(...p.rows.map((r) => r.intent));
        continue;
      }
      if (writePress({ ...p, owner: this.name }, scope) === "lost") named = false;
      rows.push(...p.rows.map((r) => ({ ...r, press: p.press })));
    }
    this.sayExpired(late);
    if (rows.length > 0) this.o.onInherited(rows);
    this.look();
    return named;
  }

  /** Read what stands on disk now, and wait for the tabs that hold it. */
  private look(): void {
    if (this.closed) return;
    this.foreign = pressesOf(this.o.scope).filter((p) => p.owner !== this.name);
    for (const p of this.foreign) this.owner?.watch(p.owner);
    this.repeat();
    this.o.onChange();
  }

  private repeat(): void {
    if (this.again !== null || this.closed || (this.owed.size === 0 && this.foreign.length === 0)) return;
    this.again = setTimeout(() => {
      this.again = null;
      for (const [what, go] of [...this.owed]) if (go() === "stored") this.owed.delete(what);
      if (this.foreign.length > 0) this.look();
      this.repeat();
    }, AGAIN_MS);
  }

  private off(what: string, go: () => DurableWrite): DurableWrite {
    const answer = go();
    if (answer === "lost") this.owed.set(what, go);
    else this.owed.delete(what);
    this.repeat();
    return answer;
  }

  private readonly heard = (event: Event): void => {
    const { key } = event as StorageEvent;
    if (key === null || key.startsWith(`${this.earlierKey}.`)) this.look();
    // A tab of the version before still writes there.
    if (key !== this.earlierKey) return;
    this.earlier = earlierIntents(this.o.scope);
    if (this.earlier.length > 0) this.askEarlier();
    this.o.onChange();
  };

  /** One tab at a time, or two would each make a press of the same entries. */
  private askEarlier(): void {
    if (this.earlierTimer !== null) clearTimeout(this.earlierTimer);
    this.earlierTimer = null;
    const { locks, scope } = this.o;
    if (locks === null) return this.takeEarlier();
    void locks
      .request(`ohmail.screener.earlier.${scopeSuffix(scope)}`, () => this.takeEarlier())
      .catch(() => undefined);
  }

  /** The journal before the record by press: what no tab can still be counting down on becomes this tab's press. */
  private takeEarlier(): void {
    if (this.closed) return;
    const age = (r: ScreenerIntent): number => this.o.now() - r.at;
    this.earlier = earlierIntents(this.o.scope);
    const settled = this.earlier.filter((r) => age(r) >= EARLIER_SETTLED_MS);
    if (settled.length > 0) this.convert(settled);
    if (this.earlier.length > 0) {
      const young = this.earlier.map(age).filter((ms) => ms < EARLIER_SETTLED_MS);
      const wait = EARLIER_SETTLED_MS - Math.max(0, ...young);
      this.earlierTimer = setTimeout(() => this.askEarlier(), Math.max(1, wait));
    }
    this.o.onChange();
  }

  private convert(settled: readonly ScreenerIntent[]): void {
    const { scope } = this.o;
    // One key for one entry, whoever makes the press of it: where it stands in two records it is still one decision.
    const rows = settled
      .filter((r) => !this.expired(r.at))
      .sort((a, b) => a.at - b.at)
      .map((intent) => ({ key: `earlier-${intent.at}-${intent.id}`, intent }));
    const { press, written } = rows.length > 0 ? this.arm(rows) : { press: "", written: "stored" as const };
    // Read again: a tab of that version may have written meanwhile. What will not leave the old record stays there alone.
    const rest = earlierIntents(scope).filter((r) => !settled.some((x) => x.id === r.id && x.at === r.at));
    const go = (): DurableWrite =>
      rest.length === 0
        ? durableRemove(this.earlierKey, "screener.intents")
        : durableSet(this.earlierKey, JSON.stringify(rest), "screener.intents");
    if (written === "stored" && go() === "stored") {
      this.earlier = rest;
      if (rows.length > 0) this.o.onInherited(rows.map((r) => ({ ...r, press })));
      this.sayExpired(settled.filter((r) => this.expired(r.at)));
    } else if (press !== "") cancelPress(press, scope);
  }
}

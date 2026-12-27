"use client";

/**
 * ONE RECORD PER PRESS, under a key of its own — the journal of today holds one array per account,
 * so two tabs writing decisions erase each other's rows, and a press over many senders lands row
 * by row. Here every press of every sender is a single record written in one setItem: the whole
 * press stands or nothing does, and a hand-off rewrites only its own press's key. The key sits
 * under the old prefix so every sweep of the journal's keys takes these records too.
 */

import { durableRemove, durableSet, localStorageDoor, type DurableWrite } from "../storage/durable.js";
import type { StorageScope } from "../storage/scope.js";
import {
  INTENT_HELD_IDS_MAX,
  earlierIntentsArmed,
  isIntent,
  screenerIntentsKey,
  type ScreenerIntent,
} from "./screener-intents.js";

/** One sender's line in a press: the stable key the engine sends the decision under, plus today's trimmed decision. */
export interface PressRow {
  readonly key: string;
  readonly intent: ScreenerIntent;
}

/** One press over one or more senders, written as a whole. */
export interface ScreenerPress {
  readonly v: 2;
  /** A random id — the record's name among the presses of its owner. */
  readonly press: string;
  /** The tab that holds it. */
  readonly owner: string;
  /** Epoch ms of the press. */
  readonly at: number;
  readonly rows: readonly PressRow[];
}

export function screenerPressKey(press: string, scope: StorageScope): string {
  return `${screenerIntentsKey(scope)}.${press}`;
}

function trimRow(row: PressRow): PressRow {
  return {
    key: row.key,
    intent: {
      ...row.intent,
      heldIds: row.intent.heldIds.slice(0, INTENT_HELD_IDS_MAX),
      ...(row.intent.inboxIds ? { inboxIds: row.intent.inboxIds.slice(0, INTENT_HELD_IDS_MAX) } : {}),
    },
  };
}

function byPressThenId(a: ScreenerPress, b: ScreenerPress): number {
  if (a.at !== b.at) return a.at - b.at;
  if (a.press === b.press) return 0;
  return a.press < b.press ? -1 : 1;
}

/** Write the whole press in one durableSet; a press without rows removes the record. */
export function writePress(press: ScreenerPress, scope: StorageScope): DurableWrite {
  const key = screenerPressKey(press.press, scope);
  if (press.rows.length === 0) return durableRemove(key, "screener.intents");
  const record: ScreenerPress = { ...press, rows: press.rows.map(trimRow) };
  return durableSet(key, JSON.stringify(record), "screener.intents");
}

function isPressRow(x: unknown): x is PressRow {
  if (typeof x !== "object" || x === null) return false;
  const r = x as Record<string, unknown>;
  return typeof r.key === "string" && isIntent(r.intent);
}

function isPress(x: unknown): x is ScreenerPress {
  if (typeof x !== "object" || x === null) return false;
  const r = x as Record<string, unknown>;
  return (
    r.v === 2 &&
    typeof r.press === "string" &&
    typeof r.owner === "string" &&
    typeof r.at === "number" &&
    Array.isArray(r.rows) &&
    r.rows.every(isPressRow)
  );
}

/**
 * Read fresh from storage at every call. Null for absent, unreadable, another `v`, a wrong-typed
 * field or one bad row; an unreadable record is LEFT in storage, never removed here.
 */
export function readPress(press: string, scope: StorageScope): ScreenerPress | null {
  const raw = localStorageDoor("screener.intents").get(screenerPressKey(press, scope));
  if (raw === null) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    // Its own name must be the key's: written back, a record goes to the name it carries.
    return isPress(parsed) && parsed.press === press ? parsed : null;
  } catch {
    return null;
  }
}

/** Every readable press of this scope, oldest press first. Blocked storage reads as none: the door's keys answer `[]`. */
export function pressesOf(scope: StorageScope): ScreenerPress[] {
  const door = localStorageDoor("screener.intents");
  const prefix = `${screenerIntentsKey(scope)}.`;
  const ids = door
    .keys()
    .filter((key) => key.startsWith(prefix))
    .map((key) => key.slice(prefix.length));
  const found: ScreenerPress[] = [];
  for (const id of ids) {
    const record = readPress(id, scope);
    if (record !== null && record.rows.length > 0) found.push(record);
  }
  return found.sort(byPressThenId);
}

/** Write the record back without one row; the last row's hand-off removes the record. */
export function handOff(press: string, intentId: string, scope: StorageScope): DurableWrite {
  const record = readPress(press, scope);
  if (record === null) return "stored";
  const kept = record.rows.filter((row) => row.intent.id !== intentId);
  if (kept.length === record.rows.length) return "stored";
  return writePress({ ...record, rows: kept }, scope);
}

/** Replace the row of the same intent id and key; a late write answers "gone", never reviving a cancelled press. */
export function replaceRow(press: string, row: PressRow, scope: StorageScope): DurableWrite | "gone" {
  const record = readPress(press, scope);
  if (record === null) return "gone";
  const at = record.rows.findIndex((r) => r.intent.id === row.intent.id && r.key === row.key);
  if (at < 0) return "gone";
  const rows = [...record.rows];
  rows[at] = row;
  return writePress({ ...record, rows }, scope);
}

/** Remove the whole record; one that will not go is emptied where it stands, so that nobody finds a decision in it. */
export function cancelPress(press: string, scope: StorageScope): DurableWrite {
  const key = screenerPressKey(press, scope);
  if (durableRemove(key, "screener.intents") === "stored") return "stored";
  const empty: ScreenerPress = { v: 2, press, owner: "", at: 0, rows: [] };
  durableSet(key, JSON.stringify(empty), "screener.intents");
  return "lost";
}

/** Whether any decision taken on this device still waits out its Undo, or for a tab to carry it out. */
export function screenerIntentsArmed(scope: StorageScope): boolean {
  return pressesOf(scope).length > 0 || earlierIntentsArmed(scope);
}

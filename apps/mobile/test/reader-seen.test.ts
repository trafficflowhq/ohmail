import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { THREAD_READ_HOLD_MS, createThreadRead, threadWalk, type ThreadRead } from "@ohmail/client-engine";
import {
  coverReader, onReaderCover, readerSees, resetReaderCoverForTests, setReaderWindowFocused,
} from "../src/ui/reader-cover";
import { withoutComments } from "../../../scripts/lib/source-scan.mjs";

/**
 * THE PHONE READER'S THREAD-READ ADAPTER, numbers only (owner ruling 2026-10-23: having seen the
 * top of a message is reading it): the engine's rule over React Native's layout reports, in content
 * coordinates. An 800dp scroll view; the opened message's sender row at 0..40 of its section, its body
 * from 100, its end at 300; members below from 400, each with its header at 18..48, its body from 60
 * and its end at 360. A body's first lines are 74dp (three of the stream's 24.65dp lines). A message
 * turns read once its top has been in view for the 0.7 s dwell. Frames and the dwell's timer run by hand.
 */

const HOLD = THREAD_READ_HOLD_MS;
let reads: string[][] = [];
let heres: (string | null)[] = [];
let frames: (() => void)[] = [];
let timers: { at: number; run: () => void }[] = [];
let clock = 0;
let unread = new Set<string>();
let ready = (_id: string): boolean => true;
let opened: string | null = "open";
let active = true;
let record: ThreadRead;
let knew: ((id: string) => boolean) | undefined;
const flush = (): void => { for (let i = 0; i < 10 && frames.length > 0; i++) { const run = frames; frames = []; for (const f of run) f(); } };
/** Time passes by `ms` (the looks already asked for run first): the dwell's timers that fall due run, and the looks they ask for. */
const pass = (ms: number): void => {
  flush();
  clock += ms;
  for (;;) {
    const due = timers.filter((t) => t.at <= clock);
    if (due.length === 0) break;
    timers = timers.filter((t) => t.at > clock);
    for (const t of due) t.run();
    flush();
  }
};
/** The opened section at the column's top, two members of 400dp below it from y 400. */

beforeEach(() => {
  reads = []; heres = []; frames = []; timers = []; clock = 1000; opened = "open"; active = true;
  unread = new Set(["open", "m1", "m2"]);
  ready = () => true;
  record = createThreadRead();
  record.enter(clock);
  knew = undefined;
});


/**
 * FIFTEEN MESSAGES, THE LAST THREE UNREAD, landed at the end: m1..m14 above the opened m15, 400dp each
 * but m13 (900) and m14 (580); the opened message from 6560, the content 6800, the view on its last 800.
 */

/**
 * THE WALK (o9): the ring is the LAST message whose top has crossed a reading line 30 % down the
 * view; at the top only the first, at the very end the last even when it is one line, never a step
 * back on a one-way scroll. Time order: m1 and m2 (900dp each) above the opened message, which is
 * one line (30dp) at the bottom. Content 1936 in an 800dp view: the scroll's range is 1136.
 */



describe("only while nothing covers the reader and its window has the focus", () => {
  /** The adapter as the reader wires it: it looks only while `readerSees`, and again when a cover goes. */
  afterEach(() => resetReaderCoverForTests());





  it("two covers: the reader is in sight only once both are gone", () => {
    const one = coverReader();
    const two = coverReader();
    expect(readerSees("active")).toBe(false);
    one();
    expect(readerSees("active")).toBe(false);
    two();
    expect(readerSees("active")).toBe(true);
    expect(readerSees("background"), "an app away is never in sight").toBe(false);
  });
});






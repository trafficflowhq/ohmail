/** @vitest-environment jsdom */
/**
 * A tab restored from the browser's cache keeps its storage but hears no storage event, so the
 * notice choices' version must move on a persisted pageshow too: a switch flipped elsewhere while
 * this tab was away must reach the notices' caller when the tab returns.
 */
import { describe, expect, it } from "vitest";
import {
  NOTIFICATION_CHANNELS_KEY,
  noticeChoicesVersion,
  readChannels,
} from "../../src/notices/browser-channels.js";

const SCOPE = "agenda-local";
const scopedKey = `${NOTIFICATION_CHANNELS_KEY}.${SCOPE}`;

function ohboxNow(): boolean {
  return readChannels(SCOPE).ohbox;
}

describe("the notice choices after a restored page", () => {
  it("rereads the stored switches for every subscriber on a persisted pageshow", () => {
    localStorage.setItem(scopedKey, JSON.stringify({ ohbox: true }));
    const start = noticeChoicesVersion.read();
    const seenFirst: boolean[] = [];
    const seenSecond: boolean[] = [];
    const stopFirst = noticeChoicesVersion.subscribe(() => seenFirst.push(ohboxNow()));
    const stopSecond = noticeChoicesVersion.subscribe(() => seenSecond.push(ohboxNow()));
    try {
      // Another tab's write: this tab's jar moves, no storage event reaches it.
      localStorage.setItem(scopedKey, JSON.stringify({ ohbox: false }));
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    } finally {
      stopFirst();
      stopSecond();
      localStorage.removeItem(scopedKey);
    }
    expect(seenFirst).toEqual([false]);
    expect(seenSecond).toEqual([false]);
    expect(noticeChoicesVersion.read() - start).toBe(1);
  });

  it("moves the version only for scoped writes, and not once every subscriber left", () => {
    localStorage.setItem(scopedKey, JSON.stringify({ ohbox: true }));
    const start = noticeChoicesVersion.read();
    const seen: boolean[] = [];
    const stopOne = noticeChoicesVersion.subscribe(() => seen.push(ohboxNow()));
    const stopTwo = noticeChoicesVersion.subscribe(() => {
      /* a second listener this case removes again */
    });
    try {
      stopTwo();
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: false }));
      window.dispatchEvent(new StorageEvent("storage", { key: "ohmail.somewhere.else" }));
      expect(noticeChoicesVersion.read()).toBe(start);
      expect(seen).toEqual([]);
      window.dispatchEvent(new StorageEvent("storage", { key: scopedKey }));
      expect(seen).toEqual([true]);
      expect(noticeChoicesVersion.read() - start).toBe(1);
      stopOne();
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
      expect(noticeChoicesVersion.read()).toBe(start + 1);
    } finally {
      stopOne();
      stopTwo();
      localStorage.removeItem(scopedKey);
    }
  });
});

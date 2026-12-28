import { describe, expect, it, vi } from "vitest";
import { localeSequencer } from "../src/i18n/sequencer";
import type { AppLocale } from "../src/i18n/locale";

/**
 * ═══ THE SUCCESS THE REFUSAL IN FRONT OF IT HIDES ═════════════════════════════════════════════
 *
 * The German write starts, System is queued behind it, German lands, and System is then refused.
 * The device now holds German, but the superseded press published nothing and the refusal
 * published nothing either, so the screen stayed English while the store said German — a wake and
 * the next launch both disagreed with what the Settings row had just shown. A successful write is
 * kept as a pending success; the newest live press publishes it, refused or not.
 */

const deferred = <T,>() => {
  let settle!: (value: T) => void;
  let fail!: (reason: Error) => void;
  const promise = new Promise<T>((res, rej) => { settle = res; fail = rej; });
  return { promise, settle, fail };
};

describe("a refusal arriving after a successful write", () => {
  /** Boot in English, device English; every write is held until the case releases it. */
  const rig = () => {
    const published: AppLocale[] = [];
    const chosenSeen: (AppLocale | null)[] = [];
    const busySeen: boolean[] = [];
    const writes: { next: AppLocale | null; release: () => void; fail: (e: Error) => void }[] = [];
    const seq = localeSequencer({
      read: () => Promise.resolve("en"),
      write: (next) => {
        const d = deferred<void>();
        writes.push({ next, release: () => d.settle(undefined), fail: (e) => d.fail(e) });
        return d.promise;
      },
      device: () => "en",
      publish: (l) => { published.push(l); },
      onChosen: (c) => { chosenSeen.push(c); },
      onBusy: (b) => { busySeen.push(b); },
    });
    return { seq, published, chosenSeen, busySeen, writes };
  };

  it("a refusal behind a successful press still lands the successful choice", async () => {
    const r = rig();
    await r.seq.boot();
    const first = r.seq.set("de");
    await vi.waitFor(() => expect(r.writes).toHaveLength(1));
    const second = r.seq.set(null);
    const refused = expect(second).rejects.toThrow("refused");
    r.writes[0]!.release();
    await first;
    await vi.waitFor(() => expect(r.writes).toHaveLength(2));
    r.writes[1]!.fail(new Error("refused"));
    await refused;
    expect(r.writes.map((w) => w.next)).toEqual(["de", null]);
    expect(r.seq.chosen(), "the refusal dropped the choice the device now holds").toBe("de");
    expect(r.chosenSeen.at(-1)).toBe("de");
    expect(r.published).toEqual(["en", "de"]);
    expect(r.busySeen).toEqual([true, true, false]);
    r.seq.wake();
    expect(r.published.at(-1), "the wake lost the successful choice").toBe("de");
  });

  it("when both writes succeed the newest wins and German never flashes", async () => {
    const r = rig();
    await r.seq.boot();
    const first = r.seq.set("de");
    await vi.waitFor(() => expect(r.writes).toHaveLength(1));
    const second = r.seq.set(null);
    r.writes[0]!.release();
    await first;
    await vi.waitFor(() => expect(r.writes).toHaveLength(2));
    r.writes[1]!.release();
    await second;
    expect(r.seq.chosen(), "the store ended on System and chosen must agree").toBeNull();
    expect(r.chosenSeen).toEqual(["en", null]);
    expect(r.published).toEqual(["en", "en"]);
  });
});
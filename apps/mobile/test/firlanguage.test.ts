import { describe, expect, it, vi } from "vitest";
import { localeSequencer } from "../src/i18n/sequencer";
import type { AppLocale } from "../src/i18n/locale";

/**
 * ═══ THE SAVED LANGUAGE SURVIVES A REFUSED PRESS DURING THE LAUNCH READ ════════════════════════
 *
 * The first-start page allows a language press while the launch read is in flight. When that
 * press's write is refused, the old boot dropped the stored answer it had already read: the
 * press saved nothing, yet the stored German never applied and the launch stayed English. The
 * boot read must wait for the presses it raced with, and drop its answer only when one of them
 * actually saved a language.
 */

const deferred = <T,>() => {
  let settle!: (value: T) => void;
  let fail!: (reason: Error) => void;
  const promise = new Promise<T>((res, rej) => { settle = res; fail = rej; });
  return { promise, settle, fail };
};

describe("a language press during the launch read", () => {
  /** The launch read is held; every write is held until the case releases it; device English. */
  const rig = () => {
    const published: AppLocale[] = [];
    const chosenSeen: (AppLocale | null)[] = [];
    const read = deferred<AppLocale | null>();
    const writes: { next: AppLocale | null; settle: () => void; fail: (e: Error) => void }[] = [];
    const seq = localeSequencer({
      read: () => read.promise,
      write: (next) => {
        const held = deferred<void>();
        writes.push({ next, settle: () => held.settle(undefined), fail: (e) => held.fail(e) });
        return held.promise;
      },
      device: () => "en",
      publish: (l) => { published.push(l); },
      onChosen: (c) => { chosenSeen.push(c); },
      onBusy: () => {},
    });
    return { seq, published, chosenSeen, read, writes };
  };

  it("a refused press during the read leaves the stored language to apply", async () => {
    const r = rig();
    const booting = r.seq.boot();
    const setting = r.seq.set("de");
    const refused = expect(setting).rejects.toThrow("failed");
    await vi.waitFor(() => expect(r.writes).toHaveLength(1));
    r.writes[0]!.fail(new Error("failed"));
    await refused;
    r.read.settle("de");
    await booting;
    expect(r.seq.chosen(), "a refused press burned the stored choice").toBe("de");
    expect(r.chosenSeen, "the stored language was not adopted once").toEqual(["de"]);
    expect(r.published).toEqual(["de"]);
    r.seq.wake();
    expect(r.published).toEqual(["de", "de"]);
  });

  it("a press that saved a language during the read still beats the stored value", async () => {
    const r = rig();
    const booting = r.seq.boot();
    const setting = r.seq.set(null);
    await vi.waitFor(() => expect(r.writes).toHaveLength(1));
    r.read.settle("de");            // released while the System write is still in flight
    r.writes[0]!.settle();
    await Promise.all([booting, setting]);
    expect(r.seq.chosen(), "the store ended on System and chosen must agree").toBeNull();
    expect(r.chosenSeen).toEqual([null]);
    expect(r.published).toEqual(["en"]);
  });
});
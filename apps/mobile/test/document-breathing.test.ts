/**
 * THE PERSON MAY TAKE LONGER THAN A MINUTE. Looking at a letter's file and choosing a save folder both wait on the
 * person: they read for a long while, or hunt for a folder. The page gives these two waits a longer deadline than the
 * bridge's default minute, so a calm answer at ninety seconds still lands.
 */
import { describe, expect, it, vi } from "vitest";
import { createBridge } from "../web/src/bridge";
import type { PagePort } from "../web/src/port";
import { phoneFileShell, phoneLook } from "../web/src/file-shell";

const EPOCH = "e1";

/** A bridge over a recorded port: every posted frame is kept, and native's answers ride the captured receiver. */
function harness() {
  const posted: Record<string, unknown>[] = [];
  let receive: (text: string) => void = () => {};
  const port: PagePort = {
    post: (text) => { posted.push(JSON.parse(text) as Record<string, unknown>); },
    listen: (take) => { receive = take; return () => {}; },
  };
  const bridge = createBridge(port, EPOCH);
  const reply = (ask: Record<string, unknown>, answer: Record<string, unknown>) =>
    receive(JSON.stringify({ id: ask.id, epoch: EPOCH, ok: true, ...answer }));
  return { bridge, posted, reply };
}

describe("the page's wait for the person", () => {
  it("a look still lands when the person closes the viewer after a long read", async () => {
    vi.useFakeTimers();
    const { bridge, posted, reply } = harness();
    const done = Promise.resolve(phoneLook(bridge, "display")("m", "att-1")).catch(() => false);
    await vi.advanceTimersByTimeAsync(90_000);
    reply(posted[0]!, { shown: "shown" });
    expect(await done, "a calm answer at ninety seconds was cut by a minute").toBe(true);
    expect(posted.map((p) => p.kind)).toEqual(["file.show"]);
    vi.useRealTimers();
  });

  it("a save still lands when the person picks a folder after a long search", async () => {
    vi.useFakeTimers();
    const { bridge, posted, reply } = harness();
    const done = Promise.resolve(phoneFileShell(bridge, "display").save("att-1", "Invoice.pdf")).catch(() => false);
    await vi.advanceTimersByTimeAsync(90_000);
    reply(posted[0]!, { saved: "saved" });
    expect(await done, "a chosen folder after ninety seconds was cut by a minute").toBe(true);
    expect(posted.map((p) => p.kind)).toEqual(["file.save"]);
    vi.useRealTimers();
  });

  it("a person who puts the picker away is told nothing", async () => {
    vi.useFakeTimers();
    const { bridge, posted, reply } = harness();
    const done = Promise.resolve(phoneFileShell(bridge, "display").save("att-1", "Invoice.pdf")).catch(() => false);
    await vi.advanceTimersByTimeAsync(90_000);
    reply(posted[0]!, { saved: "cancelled" });
    expect(await done).toBe(false);
    expect(posted.map((p) => p.kind)).toEqual(["file.save"]);
    vi.useRealTimers();
  });
});
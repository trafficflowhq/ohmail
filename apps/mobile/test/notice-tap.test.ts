/** @vitest-environment jsdom */
/**
 * A TAP ON ANDROID'S NEW-MAIL NOTICE OPENS THE LETTER. The page keeps the letter under a random handle and
 * hands native only that; the guard and the door carry it closed, last and only for one identified arrival;
 * a widget tap of the notice action is a generation's alone; and the tap lands the letter's place, or nowhere
 * where no letter was kept.
 */
import { describe, expect, it, vi } from "vitest";
import { captureWidgetLink, isWidgetGeneration, watchMailWidgetLinks } from "../src/calendar/opened";
import { noticeDoor } from "../src/notices/notice-door";
import { BridgeRefused, type Bridge } from "../web/src/bridge";
import type { MailNoticeDetails, Notice } from "../web/src/engine-package";
import { phoneNoticeEmitter } from "../web/src/notice-emitter";
import { keepNoticeLetter, noticeLetter, noticeLetters, openNoticeLetter } from "../web/src/notice-letter";
import { A, pageOver, phone, recordingNative } from "./helpers/notice-phone";

/** A bridge that records what the page asks, and answers as told — the emitter suite's own, beside this one. */
function recordingBridge(answer: () => Promise<unknown> = async () => ({ notice: "posted" })) {
  const asked: { kind: string; ask: unknown }[] = [];
  const bridge: Pick<Bridge, "request"> = {
    request: ((kind: string, ask: unknown) => { asked.push({ kind, ask }); return answer(); }) as Bridge["request"],
  };
  return { bridge, asked };
}

const DETAILS: MailNoticeDetails = { sender: "someone@example.test", subject: "About the meeting" };

describe("a tap on the notice opens the letter", () => {
  it("carries the handle of one identified arrival, with or without its details, and nothing else", async () => {
    const { bridge, asked } = recordingBridge();
    const handle = crypto.randomUUID();
    const emitter = phoneNoticeEmitter(bridge, ["ohbox", "screener", "pairing"], { keep: () => handle, drop: () => undefined });
    if (emitter === "none") throw new Error("no emitter");
    await emitter.post({ kind: "ohbox", count: 1 } as Notice, () => true, "box:42", DETAILS);
    await emitter.post({ kind: "ohbox", count: 1 } as Notice, () => true, "box:43");
    await emitter.post({ kind: "ohbox", count: 2 } as Notice, () => true, "box:44");
    await emitter.post({ kind: "screener", count: 1 } as Notice, () => true, "box:45");
    await emitter.post({ kind: "pairing", change: "paired", device: null } as Notice);
    expect(asked).toEqual([
      { kind: "act", ask: { act: "notices.post", notice: { kind: "ohbox", count: 1 }, details: DETAILS, open: handle } },
      { kind: "act", ask: { act: "notices.post", notice: { kind: "ohbox", count: 1 }, open: handle } },
      { kind: "act", ask: { act: "notices.post", notice: { kind: "ohbox", count: 2 } } },
      { kind: "act", ask: { act: "notices.post", notice: { kind: "screener", count: 1 } } },
      { kind: "act", ask: { act: "notices.post", notice: { kind: "pairing", change: "paired", device: null } } },
    ]);
    // A maker that keeps nothing leaves the notice without a handle, and the letter stays on the page.
    const kept = recordingBridge();
    const bare = phoneNoticeEmitter(kept.bridge, ["ohbox"], { keep: () => null, drop: () => undefined });
    if (bare === "none") throw new Error("no emitter");
    await bare.post({ kind: "ohbox", count: 1 } as Notice, () => true, "box:46", DETAILS);
    expect(kept.asked).toEqual([
      { kind: "act", ask: { act: "notices.post", notice: { kind: "ohbox", count: 1 }, details: DETAILS } },
    ]);
  });

  it("keeps the last few letters per account, each under its own handle and scope", () => {
    globalThis.localStorage.clear();
    const handles = Array.from({ length: 9 }, (_, i) => keepNoticeLetter("scope-a", `box:${i}`)!);
    expect(handles.every(isWidgetGeneration), "a handle is a widget generation").toBe(true);
    expect(new Set(handles).size).toBe(9);
    expect(handles.map((handle) => noticeLetter("scope-a", handle)), "the ninth lets the first go")
      .toEqual([null, "box:1", "box:2", "box:3", "box:4", "box:5", "box:6", "box:7", "box:8"]);
    expect(noticeLetter("scope-b", handles[8]!), "another account's is not this one's").toBeNull();
    expect(noticeLetter("scope-a", crypto.randomUUID())).toBeNull();
    expect(keepNoticeLetter("scope-a", "box:1/../../settings"), "no place takes it").toBeNull();
  });

  it("reads damaged text as nothing kept, and keeps none where the storage is full", () => {
    globalThis.localStorage.clear();
    const scope = "scope-a";
    const handle = keepNoticeLetter(scope, "box:42")!;
    const key = globalThis.localStorage.key(0)!;
    expect(key.startsWith("ohmail.notices.letter.")).toBe(true);
    for (const text of ["not json", "{}", "null", JSON.stringify([[handle, 7]]), JSON.stringify([[handle, "box:42", 1]])]) {
      globalThis.localStorage.setItem(key, text);
      expect(noticeLetter(scope, handle), text).toBeNull();
    }
    const refuse = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("full"); });
    expect(keepNoticeLetter(scope, "box:44")).toBeNull();
    refuse.mockRestore();
  });

  it("admits the handle only for one identified arrival and only as a widget generation", async () => {
    const p = phone();
    const bridge = pageOver(p.deps);
    const handle = crypto.randomUUID();
    await expect(bridge.request("act", { act: "notices.post", notice: { kind: "ohbox", count: 1 }, open: handle } as never))
      .resolves.toEqual({ notice: "posted" });
    for (const [notice, open] of [
      [{ kind: "ohbox", count: 2 }, handle],
      [{ kind: "screener", count: 1 }, handle],
      [{ kind: "pairing", change: "paired", device: null }, handle],
      [{ kind: "ohbox", count: 1 }, "someone@example.test"],
      [{ kind: "ohbox", count: 1 }, "a/b"],
      [{ kind: "ohbox", count: 1 }, handle.toUpperCase()],
      [{ kind: "ohbox", count: 1 }, ""],
    ] as const) {
      await expect(bridge.request("act", { act: "notices.post", notice, open } as never), JSON.stringify([notice, open]))
        .rejects.toEqual(new BridgeRefused("malformed"));
    }
  });

  it("hands the poster the handle as its last argument, and null where there is none", async () => {
    const made = recordingNative();
    const door = noticeDoor(phone({ native: made.native }).deps);
    const handle = crypto.randomUUID();
    await door.post({ kind: "ohbox", count: 1 }, undefined, handle);
    await door.post({ kind: "ohbox", count: 1 }, DETAILS, handle);
    await door.post({ kind: "ohbox", count: 1 });
    expect(made.posts).toEqual([
      [A, "ohbox", 1, null, null, handle],
      [A, "ohbox", 1, null, null, null],
    ]);
    expect(made.previews, "the preview carries the handle beside its two words").toEqual([[A, DETAILS.sender, DETAILS.subject, handle]]);
  });

  it("lands a notice tap on the letter's link, and a tag never carries it", () => {
    const generation = crypto.randomUUID();
    const tag = "a".repeat(64);
    const arrived: { generation: string; action: string }[] = [];
    const stop = watchMailWidgetLinks((next) => { arrived.push(next); });
    try {
      expect(captureWidgetLink(`ohmail://mail-widget/${generation}/notice`)).toBe(true);
      expect(arrived).toEqual([{ generation, action: "notice" }]);
      expect(captureWidgetLink(`ohmail://mail-widget/${tag}/notice`)).toBe(true);
      expect(arrived, "a tag never carries the notice action").toEqual([{ generation, action: "notice" }]);
    } finally {
      stop();
    }
  });

  it("opens the letter's place, and moves nothing for a handle under which nothing is kept", () => {
    globalThis.localStorage.clear();
    const places: string[] = [];
    const open = (scope: string, handle: string) => openNoticeLetter(scope, handle, (fragment) => { places.push(fragment); });
    const handle = keepNoticeLetter("scope-a", "box:42")!;
    open("scope-a", handle);
    open("scope-b", handle);
    open("scope-a", crypto.randomUUID());
    expect(places).toEqual(["#/ohbox/m/box:42"]);
  });

  it("keeps the letter of a notice that stands while later ones are never drawn with the app in front", async () => {
    globalThis.localStorage.clear();
    let front = false;
    const letters = noticeLetters("scope-a");
    const handles: string[] = [];
    const p = phone({ inFront: () => front });
    const emitter = phoneNoticeEmitter(pageOver(p.deps), ["ohbox"], {
      ...letters,
      keep: (letter) => { const handle = letters.keep(letter); handles.push(handle!); return handle; },
    });
    if (emitter === "none") throw new Error("no emitter");
    expect(await emitter.post({ kind: "ohbox", count: 1 }, () => true, "box:0")).toBe(true);
    front = true;
    for (let i = 1; i <= 8; i++) expect(await emitter.post({ kind: "ohbox", count: 1 }, () => true, `box:${i}`)).toBe(false);
    expect(handles.map((handle) => noticeLetter("scope-a", handle))).toEqual(["box:0", ...Array.from({ length: 8 }, () => null)]);
  });
});

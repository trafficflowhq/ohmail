/** @vitest-environment jsdom */
/**
 * THE APP TIMES ITSELF FROM THE FRAME'S FIRST DRAW (`MailBoot` on the mail ground). The cold start's own measure, "a
 * list a person can use", is marked once mail is on screen, or once an empty mailbox has been drained: never before,
 * so the figure is the wait a person sat through and not the first draw of an empty frame.
 */
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OhmailEngine } from "@ohmail/client-engine";
import { EngineContext } from "@ohmail/app-logic/engine";
import { resetUiVitalsForTest, startupMarks } from "@ohmail/app-logic/session/ui-vitals";
import { SYNC_BOOTSTRAPPING, SYNC_SETTLED, type SyncStatus } from "@ohmail/app-logic/session/sync-scheduler";
import type { FramePlaces } from "../../src/frame/contract.js";
import { Frame } from "../../src/frame/Frame.js";
import { MailGround } from "../../src/mail/index.js";
import { TextProvider } from "../../src/text/index.js";
import { fakeMail, letter, WORDS } from "../reader/support/mail.js";
import { fakeHost } from "../support/fake-host.js";
import { fakeAddress } from "../support/fake-window.js";

const prepareSettings = vi.fn();
const PLACES: Partial<FramePlaces> = {
  settings: {
    id: "settings",
    body: "settings",
    rail: { group: "more", icon: "settings", label: "title", preload: prepareSettings },
    panes: { kind: "wide", Wide: () => null },
  },
  ohbox: { id: "ohbox", body: "ohbox", rail: null, panes: { kind: "wide", Wide: () => <p>the Ohbox</p> } },
};

/** The frame over the ground, its engine's sync in the state a case names. */
function drawn(
  engine: OhmailEngine,
  sync: SyncStatus,
  path = "#/ohbox",
  surface: "web" | "pairedPage" = "web",
) {
  const { host } = fakeHost({
    engine,
    service: "self",
    scope: "acct-1",
    places: PLACES,
    above: MailGround,
    address: fakeAddress(path),
  });
  Object.assign(host.device.build, { surface });
  return (
    <EngineContext.Provider value={{ engine, demo: false, serverDemo: false, sync }}>
      <TextProvider locale="en" messages={WORDS.en} timeZone="Europe/Zurich">
        <Frame host={host} />
      </TextProvider>
    </EngineContext.Provider>
  );
}
const usable = (): number | null => startupMarks().listUsable;

beforeEach(() => {
  resetUiVitalsForTest();
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
});
afterEach(() => {
  cleanup();
  resetUiVitalsForTest();
});

describe("cold start to a usable list, marked by the ground", () => {
  it("is not marked while nothing is on screen, and is marked once the first letter arrives", () => {
    const mail = fakeMail([]);
    render(drawn(mail.engine, SYNC_BOOTSTRAPPING));
    expect(usable(), "marked before any mail was on screen").toBeNull();
    act(() => mail.add(letter("m1")));
    expect(usable()).not.toBeNull();
  });

  it("an empty mailbox is marked once it has been drained, and the first figure stands", () => {
    const mail = fakeMail([]);
    const view = render(drawn(mail.engine, SYNC_BOOTSTRAPPING));
    expect(usable()).toBeNull();
    view.rerender(drawn(mail.engine, SYNC_SETTLED));
    const first = usable();
    expect(first).not.toBeNull();
    act(() => mail.add(letter("m1")));
    expect(usable(), "a later draw wrote over the cold figure").toBe(first);
  });
});

const prepare = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("../../src/write/rich-entry.js", async (original) => ({
  ...(await original<typeof import("../../src/write/rich-entry.js")>()),
  prepareWriting: prepare,
}));

it.each(["hidden", "saving data", "visible"])(
  "waits for the first list and idle before preparing writing while %s",
  async (mode) => {
    vi.useFakeTimers();
    let idle: (() => void) | undefined;
    vi.stubGlobal("requestIdleCallback", (callback: () => void) => {
      idle = callback;
      return 1;
    });
    vi.stubGlobal("cancelIdleCallback", vi.fn());
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    const connection = Object.getOwnPropertyDescriptor(navigator, "connection");
    Object.defineProperty(navigator, "connection", {
      value: { saveData: mode === "saving data" },
      configurable: true,
    });
    try {
      const mail = fakeMail([]);
      const view = render(drawn(mail.engine, SYNC_BOOTSTRAPPING));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000);
      });
      expect(prepare).not.toHaveBeenCalled();
      view.rerender(drawn(mail.engine, SYNC_SETTLED));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1999);
      });
      expect(prepare).not.toHaveBeenCalled();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(prepare).not.toHaveBeenCalled();
      if (mode === "hidden") visibility.mockReturnValue("hidden");
      if (mode === "visible") {
        visibility.mockReturnValue("hidden");
        // A background tab must already have its imports when a release lands.
        idle?.();
        expect(prepare).toHaveBeenCalledOnce();
        idle = undefined;
        visibility.mockReturnValue("visible");
        document.dispatchEvent(new Event("visibilitychange"));
        expect(idle).toBeUndefined();
      }
      (idle as (() => void) | undefined)?.();
      view.unmount();
      render(drawn(mail.engine, SYNC_SETTLED));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000);
      });
      idle?.();
      expect(prepare).toHaveBeenCalledTimes(1);
      expect(prepareSettings).toHaveBeenCalledTimes(1);
    } finally {
      cleanup();
      if (connection) Object.defineProperty(navigator, "connection", connection);
      else Reflect.deleteProperty(navigator, "connection");
      vi.useRealTimers();
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
      prepare.mockClear();
      prepareSettings.mockClear();
    }
  },
);

it("keeps warming after leaving the list and retries serially on idle and online", async () => {
  vi.useFakeTimers();
  const mail = fakeMail([]);
  prepare.mockClear();
  let release!: () => void;
  prepare
    .mockRejectedValueOnce(Error("offline"))
    .mockRejectedValueOnce(Error("offline"))
    .mockImplementationOnce(
      () =>
        new Promise<void>((done) => {
          release = done;
        }),
    );
  try {
    const view = render(drawn(mail.engine, SYNC_SETTLED, "#/action"));
    const tick = async (n: number) =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(n);
      });
    await tick(1500);
    view.rerender(drawn(mail.engine, SYNC_SETTLED, "#/screener"));
    await tick(500);
    expect(prepare).toHaveBeenCalledTimes(1);
    await tick(2000);
    expect(prepare).toHaveBeenCalledTimes(2);
    window.dispatchEvent(new Event("online"));
    await tick(1);
    expect(prepare).toHaveBeenCalledTimes(3);
    window.dispatchEvent(new Event("online"));
    await tick(3000);
    release();
    await tick(3000);
    expect(prepare).toHaveBeenCalledTimes(3);
  } finally {
    prepare.mockReset();
    vi.useRealTimers();
  }
});

it.each(["said", "not said"])(
  "asks for no view while the browser is offline, and starts when the connection is back: %s",
  async (told) => {
    vi.useFakeTimers();
    prepare.mockClear();
    const connected = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    const tick = async (n: number) =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(n);
      });
    try {
      render(drawn(fakeMail([]).engine, SYNC_SETTLED));
      await tick(120_000);
      expect(prepare).not.toHaveBeenCalled();
      connected.mockReturnValue(true);
      if (told === "said") window.dispatchEvent(new Event("online"));
      await tick(told === "said" ? 1 : 60_000);
      expect(prepare).toHaveBeenCalledTimes(1);
    } finally {
      vi.restoreAllMocks();
      vi.useRealTimers();
      prepare.mockReset();
    }
  },
);

it("warms the letter, Reply and Write on intent before the idle timer", async () => {
  const { letterBody } = await import("../../src/reader/body/index.js");
  const { ReplySheet } = await import("../../src/write/reply-views.js");
  const { MailRichEditor } = await import("../../src/write/rich-entry.js");
  const preload = (view: { preload: () => Promise<void> }) => vi.spyOn(view, "preload").mockResolvedValue();
  const body = preload(letterBody);
  const reply = preload(ReplySheet);
  const editor = preload(MailRichEditor);
  try {
    const view = render(drawn(fakeMail([]).engine, SYNC_SETTLED));
    const root = view.container.querySelector(".fr-root")!;
    const controls = document.createElement("div");
    controls.innerHTML =
      '<button class="oh-row" data-message-id="letter"></button><button data-id="reply"></button><button class="oh-dock-write"></button>';
    root.append(controls);
    const send = (i: number, type: string) => controls.children[i]!.dispatchEvent(new Event(type));
    for (const event of ["pointerenter", "pointerdown", "focus"]) {
      send(0, event);
      expect(body).toHaveBeenCalledTimes(1);
      send(1, event);
      expect(reply).toHaveBeenCalledTimes(1);
      expect(editor).toHaveBeenCalledTimes(1);
      send(2, event);
      expect(editor).toHaveBeenCalledTimes(2);
      body.mockClear();
      editor.mockClear();
      reply.mockClear();
    }
  } finally {
    vi.restoreAllMocks();
  }
});

it("takes every remaining view in turn on idle even when hidden, including one registered by another view", async () => {
  const { lazyView } = await import("../../src/frame/lazy-view.js");
  const calls: string[] = [];
  let connected = true;
  const view = (name: string) =>
    lazyView(async () => {
      if (!connected) throw Error("offline");
      calls.push(name);
      return { default: () => null };
    });
  const first = view("first");
  let nested!: ReturnType<typeof view>;
  const other = lazyView(async () => {
    if (!connected) throw Error("offline");
    nested = view("nested");
    return { default: () => null };
  });
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  vi.useFakeTimers();
  const tasks: (() => void)[] = [];
  vi.stubGlobal("requestIdleCallback", (task: () => void) => tasks.push(task));
  try {
    render(drawn(fakeMail([]).engine, SYNC_SETTLED));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
      tasks.shift()?.();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(27999);
    });
    expect(calls).toEqual([]);
    visibility.mockReturnValue("hidden");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(tasks.length).toBeGreaterThan(0);
    for (let i = 0; i < 100 && tasks.length; i++) {
      const before = calls.length;
      await tasks.shift()!();
      await vi.advanceTimersByTimeAsync(0);
      expect(calls.length - before).toBeLessThanOrEqual(1);
    }
    expect(calls).toEqual(["first", "nested"]);
    visibility.mockReturnValue("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    connected = false;
    for (const door of [first, other, nested]) await expect(door.preload()).resolves.toBeUndefined();
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
}, 30000);

it("prepares Settings on a paired page even if it starts hidden", async () => {
  vi.useFakeTimers();
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  prepareSettings.mockClear();
  prepare.mockClear();
  try {
    render(drawn(fakeMail([]).engine, SYNC_SETTLED, "#/ohbox", "pairedPage"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(prepare).toHaveBeenCalledOnce();
    expect(prepareSettings).toHaveBeenCalledOnce();
  } finally {
    vi.restoreAllMocks();
    vi.useRealTimers();
  }
});

it.each([false, true])(
  "waits for two quiet seconds before each later import with idle support %s",
  async (withIdle) => {
    const { lazyView } = await import("../../src/frame/lazy-view.js");
    const calls: number[] = [];
    const view = () =>
      lazyView(async () => {
        calls.push(Date.now());
        return { default: () => null };
      });
    const doors = [view(), view()];
    vi.useFakeTimers();
    const pending: (() => Promise<void>)[] = [];
    vi.stubGlobal(
      "requestIdleCallback",
      withIdle ? (job: () => Promise<void>) => pending.push(job) : undefined,
    );
    try {
      const root = render(drawn(fakeMail([]).engine, SYNC_SETTLED)).container.querySelector(".fr-root")!;
      const tick = async (ms: number) =>
        act(async () => {
          await vi.advanceTimersByTimeAsync(ms);
        });
      await tick(2000);
      await pending.shift()?.();
      await tick(28000);
      for (const type of ["pointerdown", "scroll", "keydown"]) {
        root.dispatchEvent(new Event(type));
        await pending.shift()?.();
        await tick(1999);
        expect(calls).toHaveLength(0);
      }
      await tick(1);
      if (!withIdle) await tick(250);
      await pending.shift()?.();
      expect(calls).toHaveLength(1);
      root.dispatchEvent(new Event("keydown"));
      await pending.shift()?.();
      await tick(1999);
      expect(calls).toHaveLength(1);
      await tick(251);
      await pending.shift()?.();
      expect(calls).toHaveLength(2);
      await Promise.all(doors.map((door) => door.preload()));
      expect(calls[1]! - calls[0]!).toBeGreaterThanOrEqual(2000);
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  },
);

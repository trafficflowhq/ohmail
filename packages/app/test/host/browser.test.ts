/** @vitest-environment jsdom */
import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { browserLinkOut, browserWindowFacts, fragmentAddress, postureWindow } from "@ohmail/app/host/browser";
import { NONE, type FoldFeature, type FoldReading } from "../../src/host/index.js";
import { fakeWindow, movable } from "../support/fake-window.js";

/** The browser shells' answers to the frame's device keys: the fragment of the address bar and the window. */

afterEach(() => {
  window.history.replaceState(null, "", "#");
});

const settled = () => new Promise((r) => setTimeout(r, 30));

/** The open layers by name, as the kit's list hands them to an address. */
function layerStack() {
  let names: string[] = [];
  const told = new Set<() => void>();
  const set = (next: string[]) => {
    names = next;
    for (const changed of told) changed();
  };
  return {
    open: () => names,
    layers: {
      open: () => names.length,
      close: (left: number) => set(names.slice(0, left)),
      push: (name: string) => set([...names, name]),
      watch(changed: () => void) {
        told.add(changed);
        return () => void told.delete(changed);
      },
    },
  };
}

describe("the fragment as the frame's address", () => {
  it("reads the fragment, and a push and a replace each reach a subscriber", async () => {
    const address = fragmentAddress(window);
    const heard = vi.fn();
    const stop = address.subscribe(heard);
    address.write("#/reads", "replace");
    expect(address.read()).toBe("#/reads");
    expect(heard).toHaveBeenCalledTimes(1);
    const length = window.history.length;
    address.write("#/reads/m/42", "push");
    await new Promise((r) => setTimeout(r, 0));
    expect(address.read()).toBe("#/reads/m/42");
    expect(window.history.length).toBe(length + 1);
    expect(heard).toHaveBeenCalledTimes(2);
    stop();
    address.write("#/triage", "replace");
    expect(heard).toHaveBeenCalledTimes(2);
  });

  it("keeps list history state on the packaged file without changing its URL", async () => {
    const url = "file:///desktop/index.html?mode=engine#/ohbox";
    const dom = new JSDOM("", { url });
    const desktop = dom.window as unknown as Window;
    try {
      const address = fragmentAddress(desktop);
      const list = address.listPosition!;
      const viewport = { key: "ohbox", id: "letter", offset: -7, top: 120, footerOffset: null };
      const stop = list.watch(() => viewport);
      expect(list.capture()).toEqual(viewport);
      list.save(viewport);
      expect(desktop.location.href).toBe(url);
      expect(list.read()).toEqual(viewport);
      stop();

      address.write("#/history", "push");
      expect(address.read()).toBe("#/history");
      expect(list.read()).toBeUndefined();
      desktop.history.back();
      await vi.waitFor(() => expect(desktop.location.href).toBe(url));
      expect(list.read()).toEqual(viewport);
    } finally {
      dom.window.close();
    }
  });

  it("leaves no entry the page would start again at on the way back", async () => {
    // The web's page framework marks its own entries, and loads the page again at one that has a state without its mark.
    const dom = new JSDOM("", { url: "https://mail.test/#/ohbox" });
    const page = dom.window as unknown as Window;
    page.history.replaceState({ __NA: true, tree: ["mail"] }, "");
    const starts: string[] = [];
    page.addEventListener("popstate", (event) => {
      if (event.state && !event.state.__NA) starts.push(page.location.hash);
    });
    try {
      const address = fragmentAddress(page);
      const viewport = { key: "ohbox", id: "letter", offset: 0, top: 40, footerOffset: null };
      address.write("#/ohbox/letter", "push", "preview", viewport);
      address.keepReaderPosition!("anna", "#/ohbox/letter", { square: "letter", offset: 12 });
      address.write("#/news", "push");
      address.listPosition!.save(viewport);
      // A link of the page itself, which this app did not write.
      page.location.hash = "#/drafts";
      address.listPosition!.save(viewport);
      address.write("#/history", "push", "closed");
      for (const before of ["#/drafts", "#/news", "#/ohbox/letter", "#/ohbox"]) {
        page.history.back();
        await vi.waitFor(() => expect(page.location.hash).toBe(before));
      }
      expect(starts).toEqual([]);
      page.history.forward();
      await vi.waitFor(() => expect(page.location.hash).toBe("#/ohbox/letter"));
      expect(address.readReaderPosition!("anna", "#/ohbox/letter")).toEqual({ square: "letter", offset: 12 });
    } finally {
      dom.window.close();
    }
  });

  it("keeps the unload prompt while another frame still has an unsaved change", () => {
    const first = fragmentAddress(window).holdLeave(() => {}, window.location.hash);
    const second = fragmentAddress(window).holdLeave(() => {}, window.location.hash);
    const canUnload = () => window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
    try {
      expect(canUnload()).toBe(false);
      first();
      expect(canUnload()).toBe(false);
    } finally {
      first();
      second();
    }
    expect(canUnload()).toBe(true);
  });

  it("returns from an app-opened dialog without adding a second visit to the previous view", async () => {
    const address = fragmentAddress(window);
    address.write("#/ohbox", "replace");
    address.write("#/cal/week", "push");
    address.write("#/cal/week?panel=new", "push", "open-dialog");
    address.write("#/cal/week", "replace", "dismiss-dialog");
    await vi.waitFor(() => expect(address.read()).toBe("#/cal/week"));
    window.history.back();
    await vi.waitFor(() => expect(address.read()).toBe("#/ohbox"));
  });

  it("dismisses a directly opened dialog in its own entry and keeps the previous page", async () => {
    const address = fragmentAddress(window);
    address.write("#/ohbox", "replace");
    window.location.hash = "#/cal/week?panel=new";
    address.write("#/cal/week", "replace", "dismiss-dialog");
    expect(address.read()).toBe("#/cal/week");
    window.history.back();
    await vi.waitFor(() => expect(address.read()).toBe("#/ohbox"));
  });

  it("closes what lies over the page on Back, the newest first, before it leaves the place", async () => {
    const address = fragmentAddress(window);
    address.write("#/ohbox", "replace");
    address.write("#/reads", "push");
    const { layers, open } = layerStack();
    const stop = address.layers!(layers);
    const back = async (left: readonly string[], at: string) => {
      window.history.back();
      await vi.waitFor(() => expect([open(), address.read()]).toEqual([left, at]));
      await settled();
    };
    try {
      layers.push("chosen letters");
      layers.push("a menu");
      await settled();
      await back(["chosen letters"], "#/reads");
      await back([], "#/reads");
      await back([], "#/ohbox");
    } finally {
      stop();
    }
  });

  it("moves nothing when a layer closes by hand, and passes over its entry on Back", async () => {
    const address = fragmentAddress(window);
    address.write("#/ohbox", "replace");
    address.write("#/reads", "push");
    const { layers } = layerStack();
    const stop = address.layers!(layers);
    try {
      layers.push("a menu");
      await settled();
      const entries = window.history.length;
      layers.close(0);
      // Set from outside in the same moment, by a notification that opens its letter.
      window.location.hash = "#/settings";
      await settled();
      expect(address.read()).toBe("#/settings");
      window.history.back();
      await vi.waitFor(() => expect(address.read()).toBe("#/reads"));
      layers.push("a menu");
      await settled();
      layers.close(0);
      await settled();
      expect(window.history.length).toBe(entries + 1);
      window.history.back();
      await vi.waitFor(() => expect(address.read()).toBe("#/ohbox"));
    } finally {
      stop();
    }
  });

  it("carries Forward over the entry a menu closed by hand left, in one press, to the page after it", async () => {
    const address = fragmentAddress(window);
    address.write("#/ohbox", "replace");
    address.write("#/reads", "push");
    const { layers } = layerStack();
    const stop = address.layers!(layers);
    try {
      layers.push("a menu");
      await settled();
      layers.close(0);
      await settled();
      address.write("#/settings", "push");
      window.history.back();
      await vi.waitFor(() => expect(address.read()).toBe("#/reads"));
      window.history.back();
      await vi.waitFor(() => expect(address.read()).toBe("#/ohbox"));
      window.history.forward();
      await vi.waitFor(() => expect(address.read()).toBe("#/reads"));
      // The second press goes on over the entry the closed menu left, and stands on the page after it.
      window.history.forward();
      await vi.waitFor(() => expect(address.read()).toBe("#/settings"));
      expect(window.history.state?.ohmailLayer ?? 0).toBe(0);
    } finally {
      stop();
    }
  });

  it("passes over the entries a menu closed by hand left when the layers were dropped", async () => {
    const address = fragmentAddress(window);
    address.write("#/ohbox", "replace");
    address.write("#/reads", "push");
    const { layers } = layerStack();
    const stop = address.layers!(layers);
    layers.push("a menu");
    await settled();
    layers.close(0);
    await settled();
    // The window grew from the phone's layout to the wide one: the layers are no longer kept, the entries stay.
    stop();
    window.history.back();
    await vi.waitFor(() => expect(address.read()).toBe("#/ohbox"));
    await settled();
    expect(address.read()).toBe("#/ohbox");
  });

  it("leaves no one on the entry a menu closed by hand left when it is the last one, and loops over none", async () => {
    const address = fragmentAddress(window);
    address.write("#/ohbox", "replace");
    address.write("#/reads", "push");
    const { layers } = layerStack();
    const stop = address.layers!(layers);
    let moved = 0;
    const counted = () => {
      moved++;
    };
    try {
      layers.push("a menu");
      await settled();
      layers.close(0);
      await settled();
      // Counted from here: the way through the history, and nothing a push wrote on the way in.
      window.addEventListener("popstate", counted);
      window.history.back();
      await vi.waitFor(() => expect(address.read()).toBe("#/ohbox"));
      window.history.forward();
      await vi.waitFor(() => expect(address.read()).toBe("#/reads"));
      window.history.back();
      await vi.waitFor(() => expect(address.read()).toBe("#/ohbox"));
      expect(moved).toBeLessThanOrEqual(4);
    } finally {
      window.removeEventListener("popstate", counted);
      stop();
    }
  });

  it("goes back to the page itself when Forward ends on the entry a closed menu left", async () => {
    const address = fragmentAddress(window);
    address.write("#/ohbox", "replace");
    address.write("#/reads", "push");
    const { layers } = layerStack();
    const stop = address.layers!(layers);
    try {
      layers.push("a menu");
      await settled();
      layers.close(0);
      await settled();
      window.history.back();
      await vi.waitFor(() => expect(address.read()).toBe("#/ohbox"));
      window.history.forward();
      await vi.waitFor(() => expect(address.read()).toBe("#/reads"));
      window.history.forward();
      await vi.waitFor(() => expect(window.history.state?.ohmailLayer ?? 0).toBe(1));
      // The page's own entry stands in the end: Forward that finds nothing ahead leads nowhere else.
      await vi.waitFor(() => expect(window.history.state?.ohmailLayer ?? 0).toBe(0));
      await settled();
      expect(address.read(), "a Forward that found nothing ahead led to the page before").toBe("#/reads");
      // A page opened now takes the place of what lay ahead: the old highest place counts no more.
      layers.push("a menu");
      await settled();
      layers.close(0);
      await settled();
      window.history.back();
      await vi.waitFor(() => expect(address.read()).toBe("#/ohbox"));
      address.write("#/settings", "push");
      expect(address.read()).toBe("#/settings");
      window.history.back();
      await vi.waitFor(() => expect(address.read()).toBe("#/ohbox"));
      window.history.forward();
      await vi.waitFor(() => expect(address.read()).toBe("#/settings"));
      await settled();
      expect(address.read()).toBe("#/settings");
    } finally {
      stop();
    }
  });

  it("goes on with Forward over a closed menu's entry after the page was read anew", async () => {
    const before = fragmentAddress(window);
    before.write("#/ohbox", "replace");
    before.write("#/reads", "push");
    const old = layerStack();
    const stopOld = before.layers!(old.layers);
    old.layers.push("a menu");
    await settled();
    old.layers.close(0);
    await settled();
    before.write("#/settings", "push");
    window.history.back();
    await vi.waitFor(() => expect(before.read()).toBe("#/reads"));
    window.history.back();
    await vi.waitFor(() => expect(before.read()).toBe("#/ohbox"));
    stopOld();
    // Read anew: a list that knows nothing of what lies ahead.
    const address = fragmentAddress(window);
    const { layers } = layerStack();
    const stop = address.layers!(layers);
    try {
      window.history.forward();
      await vi.waitFor(() => expect(address.read()).toBe("#/reads"));
      window.history.forward();
      await vi.waitFor(() => expect(address.read()).toBe("#/settings"));
      await new Promise((r) => setTimeout(r, 400));
      expect(address.read(), "Forward turned round").toBe("#/settings");
    } finally {
      stop();
    }
  });

  it("stays where Forward led when the step only arrived late", async () => {
    const before = fragmentAddress(window);
    before.write("#/ohbox", "replace");
    before.write("#/reads", "push");
    const old = layerStack();
    const stopOld = before.layers!(old.layers);
    old.layers.push("a menu");
    await settled();
    old.layers.close(0);
    await settled();
    before.write("#/settings", "push");
    window.history.back();
    await vi.waitFor(() => expect(before.read()).toBe("#/reads"));
    window.history.back();
    await vi.waitFor(() => expect(before.read()).toBe("#/ohbox"));
    stopOld();
    const address = fragmentAddress(window);
    const { layers } = layerStack();
    const stop = address.layers!(layers);
    // The page's own steps are slow, each in its order; the person's are not.
    const go = window.history.go.bind(window.history);
    const slow = vi
      .spyOn(window.history, "go")
      .mockImplementation((by) => void setTimeout(() => go(by), 320));
    try {
      window.history.forward();
      await vi.waitFor(() => expect(address.read()).toBe("#/reads"));
      window.history.forward();
      await new Promise((r) => setTimeout(r, 1_500));
      expect(address.read(), "a slow step was taken back").toBe("#/settings");
      expect(window.history.state?.ohmailLayer ?? 0).toBe(0);
    } finally {
      slow.mockRestore();
      stop();
    }
  });

  it("hears one Back once after the layers were stood and dropped twice", async () => {
    const address = fragmentAddress(window);
    address.write("#/ohbox", "replace");
    address.write("#/reads", "push");
    address.write("#/settings", "push");
    const first = layerStack();
    const second = layerStack();
    const dropFirst = address.layers!(first.layers);
    const dropSecond = address.layers!(second.layers);
    try {
      second.layers.push("a menu");
      await settled();
      second.layers.close(0);
      await settled();
      dropFirst();
      dropSecond();
      window.history.back();
      await vi.waitFor(() => expect(address.read()).toBe("#/reads"));
      await settled();
      expect(address.read()).toBe("#/reads");
    } finally {
      dropFirst();
      dropSecond();
    }
  });

  it("closes a layer on Back and keeps the address the page was given under it", async () => {
    const address = fragmentAddress(window);
    address.write("#/ohbox/m/1", "push");
    const { layers, open } = layerStack();
    const stop = address.layers!(layers);
    try {
      layers.push("a menu");
      await settled();
      address.write("#/ohbox/m/2", "replace");
      window.history.back();
      await vi.waitFor(() => expect(open()).toEqual([]));
      expect(address.read()).toBe("#/ohbox/m/2");
    } finally {
      stop();
    }
  });

  it("goes where an edit held the page back from, past the question that stood over it", async () => {
    const address = fragmentAddress(window);
    address.write("#/settings/general", "push");
    const { layers } = layerStack();
    const stop = address.layers!(layers);
    let leave: (() => void) | null = null;
    const release = address.holdLeave((go) => {
      layers.push("the question");
      leave = () => {
        layers.close(0);
        go();
      };
    }, "#/settings/general");
    try {
      window.location.hash = "#/ohbox/m/42";
      await vi.waitFor(() => expect(leave).not.toBeNull());
      await settled();
      expect(address.read()).toBe("#/settings/general");
      leave!();
      await vi.waitFor(() => expect(address.read()).toBe("#/ohbox/m/42"));
    } finally {
      release();
      stop();
    }
  });

  it.each([
    ["a menu was closed on the page before", false, "#/settings"],
    ["the page got its address under a menu", true, "#/reads"],
  ])(
    "Back from an edit asks and goes one place back, without the Navigation API: %s",
    async (_, given, before) => {
      // A browser hands out another copy of an entry's state after each way through the history.
      const raw = Object.getOwnPropertyDescriptor(History.prototype, "state")!.get!;
      let copy: { of: unknown; state: unknown } | null = null;
      const forget = () => void (copy = null);
      window.addEventListener("popstate", forget, true);
      Object.defineProperty(window.history, "state", {
        configurable: true,
        get() {
          const of: unknown = raw.call(window.history);
          if (copy?.of !== of) copy = { of, state: structuredClone(of) };
          return copy!.state;
        },
      });
      const address = fragmentAddress(window);
      const { layers, open } = layerStack();
      const stop = address.layers!(layers);
      let release = () => {};
      try {
        address.write("#/reads", "push");
        address.write("#/settings", "push");
        layers.push("a menu");
        await settled();
        if (given) {
          address.write("#/settings/signatures", "replace");
          window.history.back();
          await vi.waitFor(() => expect(open()).toEqual([]));
          // Another place and back: nothing of the menu lies ahead any more.
          address.write("#/ohbox", "push");
          window.history.back();
          await vi.waitFor(() => expect(address.read()).toBe("#/settings/signatures"));
        } else {
          layers.close(0);
          await settled();
          address.write("#/settings/signatures", "push");
        }
        await settled();
        let leave: (() => void) | null = null;
        release = address.holdLeave((go) => void (leave = go), "#/settings/signatures");
        window.history.back();
        await vi.waitFor(() => expect(leave).not.toBeNull());
        await settled();
        expect(window.location.hash).toBe("#/settings/signatures");
        leave!();
        await settled();
        await settled();
        expect(address.read()).toBe(before);
      } finally {
        release();
        stop();
        window.removeEventListener("popstate", forget, true);
        Reflect.deleteProperty(window.history, "state");
      }
    },
  );

  it("costs no Back for a layer closed by hand, nor for one whose verb leaves the letter", async () => {
    const address = fragmentAddress(window);
    address.write("#/ohbox", "replace");
    address.write("#/ohbox/m/42", "push");
    const { layers } = layerStack();
    const stop = address.layers!(layers);
    try {
      layers.push("a menu");
      await settled();
      layers.close(0);
      await settled();
      layers.push("a menu");
      await settled();
      // The verb writes while its menu still stands.
      address.write("#/later", "replace");
      layers.close(0);
      await vi.waitFor(() => expect(address.read()).toBe("#/later"));
      await settled();
      window.history.back();
      await vi.waitFor(() => expect(address.read()).toBe("#/ohbox"));
    } finally {
      stop();
    }
  });

  it("writes nothing and says nothing for the fragment that already stands", () => {
    const address = fragmentAddress(window);
    address.write("#/compose", "replace");
    const heard = vi.fn();
    address.subscribe(heard);
    address.write("#/compose", "replace");
    expect(heard).not.toHaveBeenCalled();
  });
});

describe("the window as the frame's window", () => {
  it("reads the size and the pointer, keeps one object while nothing moved, and hears a resize", () => {
    const facts = browserWindowFacts(window);
    const first = facts.read();
    expect(first).toMatchObject({ width: window.innerWidth, height: window.innerHeight, posture: "flat" });
    expect(facts.read()).toBe(first);
    const heard = vi.fn();
    const stop = facts.subscribe(heard);
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
    window.dispatchEvent(new Event("resize"));
    expect(heard).toHaveBeenCalledTimes(1);
    expect(facts.read().width).toBe(390);
    stop();
  });

  it("hears text size changes without waiting for the browser window to resize", async () => {
    const root = document.documentElement;
    const facts = browserWindowFacts(window);
    const heard = vi.fn();
    const stop = facts.subscribe(heard);
    try {
      root.style.setProperty("--ui-zoom", "1.5");
      await vi.waitFor(() => expect(heard).toHaveBeenCalledOnce());
      expect(facts.read()).toMatchObject({ width: window.innerWidth, layoutWidth: window.innerWidth / 1.5 });
      root.style.color = "inherit";
      await Promise.resolve();
      expect(heard).toHaveBeenCalledOnce();
      root.style.removeProperty("--ui-zoom");
      await vi.waitFor(() => expect(heard).toHaveBeenCalledTimes(2));
    } finally {
      stop();
      root.style.removeProperty("--ui-zoom");
      root.style.removeProperty("color");
    }
  });
});

describe("the window with its fold", () => {
  const upright = (x: number, state: FoldFeature["state"]): FoldReading => ({
    folds: [{ bounds: { x, y: 0, w: 0, h: 2145 }, state, orientation: "vertical", occlusion: "none" }],
    hasFold: true,
  });

  it("says book while a fold stands upright across a window of two columns, and flat when it goes", () => {
    const win = fakeWindow({
      width: 750,
      height: 800,
      pointer: "coarse",
      posture: "flat",
      reducedMotion: false,
    });
    const fold = movable<FoldReading>(upright(375, "flat"));
    const facts = postureWindow(win, fold);
    expect(facts.read().posture).toBe("book");
    expect(facts.read(), "one object while nothing moved").toBe(facts.read());
    const heard = vi.fn();
    const stop = facts.subscribe(heard);
    fold.set({ folds: [], hasFold: true });
    expect(heard).toHaveBeenCalledTimes(1);
    expect(facts.read().posture).toBe("flat");
    win.resize(673);
    fold.set(upright(336.5, "half"));
    expect(facts.read()).toMatchObject({ width: 673, posture: "book" });
    stop();
  });

  it("is the window itself where the host has no fold", () => {
    const win = fakeWindow("phone");
    expect(postureWindow(win, NONE)).toBe(win);
  });
});

describe("a browser shell's way to an address the app itself makes", () => {
  it("opens it in a new tab that can neither reach back to this page nor say where it came from", () => {
    const opened = vi.spyOn(window, "open").mockReturnValue(null);
    try {
      browserLinkOut(window)("https://ohmail.example/download");
      expect(opened).toHaveBeenCalledTimes(1);
      const [href, target, features] = opened.mock.calls[0]!;
      expect(href).toBe("https://ohmail.example/download");
      expect(target).toBe("_blank");
      expect(String(features).split(",").sort()).toEqual(["noopener", "noreferrer"]);
    } finally {
      opened.mockRestore();
    }
  });
});

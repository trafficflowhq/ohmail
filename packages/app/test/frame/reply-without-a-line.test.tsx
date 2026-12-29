/** @vitest-environment jsdom */
/**
 * PRESSING REPLY WHEN THE CODE OF THE ANSWER CANNOT BE LOADED: the failure sentence and its Try again press stand
 * inside the window, on a phone and on a desktop. The reading sheet's dock hides itself while it holds no composer
 * (the kit's sheet.css), and the failure pane is all the dock holds at that moment, so the sentence stood with no
 * size. When the code arrives the answer opens as before and no sentence stands at any time.
 */
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { useSyncExternalStore, type ComponentType } from "react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Page } from "@playwright/test";
import { lazyView } from "../../src/frame/lazy-view.js";
import type { ReaderReply } from "../../src/reader/ports.js";
import frameEn from "../../messages/frame.en.json" with { type: "json" };
import { chromium, pageOf } from "../support/browser-page.js";
import { letter, mountReader, WORDS } from "../reader/support/mail.js";

const words = { ...WORDS.en, viewError: frameEn.viewError };

/** Stands in for the answer that loads: the composer, which the dock shows for by its own class. */
function ArrivedSheet() {
  return (
    <div className="oh-composer" data-reply="">
      the answer
    </div>
  );
}

/** The open reply's letter, as the writing store holds it: the reader's sheet asks it every render. */
function openStore() {
  let open: string | null = null;
  const told = new Set<() => void>();
  return {
    set(next: string | null) {
      open = next;
      for (const tell of told) tell();
    },
    use: () =>
      useSyncExternalStore(
        (tell) => {
          told.add(tell);
          return () => told.delete(tell);
        },
        () => open,
      ),
  };
}

/** The reader's reply over a view whose code comes from `load`: press on Reply mounts it, as write's entry does. */
function replyOver(load: () => Promise<{ default: ComponentType<{ letters: readonly string[] }> }>) {
  const store = openStore();
  const View = lazyView(load);
  function Sheet({ letters }: { letters: readonly string[] }) {
    const open = store.use();
    if (open === null || !letters.includes(open)) return null;
    return <View letters={letters} />;
  }
  const reply: ReaderReply = {
    Sheet,
    useOpen: () => (messageId: string) => void store.set(messageId),
    useVerbs: () => null,
  };
  return { store, reply };
}

const ROOMS = {
  phone: { width: 390, height: 844 },
  desktop: { width: 1280, height: 800 },
} as const;

let browser: Awaited<ReturnType<typeof chromium.launch>> | null = null;
beforeAll(async () => {
  browser = await chromium.launch();
}, 120_000);
afterAll(async () => {
  await browser?.close();
});

/** What jsdom holds, laid out in Chromium under the product's sheets and the reader's column sheet. */
async function withDrawnPage<T>(room: keyof typeof ROOMS, read: (page: Page) => Promise<T>): Promise<T> {
  const tab = await browser!.newPage({ viewport: ROOMS[room] });
  try {
    await tab.setContent(
      pageOf({ html: document.body.innerHTML, root: `data-device="${room}"` }, "", [
        "packages/app/src/reader/column.css",
      ]),
    );
    return await read(tab);
  } finally {
    await tab.close();
  }
}

type Box = { top: number; right: number; bottom: number; left: number; width: number; height: number };

/** The failure pane and its press as the browser draws them: where they stand, whether anything covers them. */
function measure() {
  const boxOf = (el: Element | null): Box | null => {
    if (el === null) return null;
    const rect = el.getBoundingClientRect();
    return {
      top: rect.top,
      right: rect.right,
      bottom: rect.bottom,
      left: rect.left,
      width: rect.width,
      height: rect.height,
    };
  };
  const inWindow = (box: Box | null): boolean =>
    box !== null &&
    box.left >= 0 &&
    box.right <= window.innerWidth &&
    box.top >= 0 &&
    box.bottom <= window.innerHeight &&
    box.width > 0 &&
    box.height > 0;
  const uncovered = (el: Element | null, box: Box | null): boolean => {
    if (el === null || box === null) return false;
    const hit = document.elementFromPoint((box.left + box.right) / 2, (box.top + box.bottom) / 2);
    return hit !== null && (hit === el || el.contains(hit));
  };
  const card = document.querySelector(".view-fail-card");
  const press = card?.querySelector("button") ?? null;
  const answer = document.querySelector(".oh-composer[data-reply]");
  const cardBox = boxOf(card);
  const pressBox = boxOf(press);
  return {
    card: cardBox,
    cardText: card?.querySelector("p")?.textContent ?? "",
    pressLabel: press?.textContent ?? "",
    pressBox,
    answerBox: boxOf(answer),
    cardInWindow: inWindow(cardBox),
    pressInWindow: inWindow(pressBox),
    cardUncovered: uncovered(card, cardBox),
    pressUncovered: uncovered(press, pressBox),
  };
}

beforeEach(() => {
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
});

describe("a reply pressed when its code does not load", () => {
  it("on a phone, the sentence and its press stand inside the window", async () => {
    const { reply } = replyOver(() => Promise.reject(new Error("the line is down")));
    mountReader({ letters: [letter("m1")], open: "m1", parts: { reply }, words, size: "phone" });
    expect(screen.queryByRole("alert")).toBeNull();
    act(() => {
      fireEvent.keyDown(document.body, { key: "r" });
    });
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    const seen = await withDrawnPage("phone", (tab) => tab.evaluate(measure));
    expect(seen.card?.height ?? 0, "the failure sentence has no size").toBeGreaterThan(0);
    expect(seen.cardInWindow, "the sentence does not stand inside the window").toBe(true);
    expect(seen.cardUncovered, "something covers the sentence").toBe(true);
    expect(seen.cardText).toContain("couldn't load");
    expect(seen.pressLabel).toBe("Try again");
    expect(seen.pressInWindow, "the press does not stand inside the window").toBe(true);
    expect(seen.pressUncovered, "something covers the press").toBe(true);
  });

  it("on a desktop, the same", async () => {
    const { reply } = replyOver(() => Promise.reject(new Error("the line is down")));
    mountReader({ letters: [letter("m1")], open: "m1", parts: { reply }, words });
    act(() => {
      fireEvent.keyDown(document.body, { key: "r" });
    });
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    const seen = await withDrawnPage("desktop", (tab) => tab.evaluate(measure));
    expect(seen.card?.height ?? 0, "the failure sentence has no size").toBeGreaterThan(0);
    expect(seen.cardInWindow).toBe(true);
    expect(seen.cardUncovered).toBe(true);
    expect(seen.pressInWindow).toBe(true);
    expect(seen.pressUncovered).toBe(true);
  });

  it("on a phone, when the code loads on the second try the answer stands and the sentence is gone", async () => {
    let tries = 0;
    const load = (): Promise<{ default: ComponentType<{ letters: readonly string[] }> }> => {
      tries += 1;
      return tries === 1
        ? Promise.reject(new Error("the line is down"))
        : Promise.resolve({ default: ArrivedSheet });
    };
    const { reply } = replyOver(load);
    mountReader({ letters: [letter("m1")], open: "m1", parts: { reply }, words, size: "phone" });
    act(() => {
      fireEvent.keyDown(document.body, { key: "r" });
    });
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    });
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    const seen = await withDrawnPage("phone", (tab) => tab.evaluate(measure));
    expect(seen.card, "the failure sentence still stands").toBeNull();
    expect(seen.answerBox?.height ?? 0, "the answer has no size").toBeGreaterThan(0);
  });

  it("on a phone, when the code loads at once no sentence stands at any time", async () => {
    const { reply } = replyOver(() => Promise.resolve({ default: ArrivedSheet }));
    mountReader({ letters: [letter("m1")], open: "m1", parts: { reply }, words, size: "phone" });
    expect(screen.queryByRole("alert")).toBeNull();
    act(() => {
      fireEvent.keyDown(document.body, { key: "r" });
    });
    await waitFor(() => expect(document.querySelector(".oh-composer[data-reply]")).toBeTruthy());
    expect(screen.queryByRole("alert")).toBeNull();
    const seen = await withDrawnPage("phone", (tab) => tab.evaluate(measure));
    expect(seen.card, "a failure sentence stands").toBeNull();
    expect(seen.answerBox?.height ?? 0, "the answer has no size").toBeGreaterThan(0);
  });
});

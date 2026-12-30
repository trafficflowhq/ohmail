/** @vitest-environment jsdom */
/**
 * UNDO SEND IN THE SHELL, with a window standing: a pressed reply is a message of its thread at once ("Sending…"
 * with Undo) and nothing is handed to the server inside the window. Undo, the press or its key, puts the reply's
 * editor back with the words as they were written and sends nothing, then or later. Left alone, the reply goes once.
 * Leaving the page inside the window sends at once, once. Without a connection when the window ends the message
 * waits in the thread and says so, and goes once on the reconnect.
 *
 * The window here is one second, so each case reads its end in real time; the mechanism is the product's (the same
 * hold on the outbox row, the same Undo), and the five seconds are a number (`UNDO_SEND_MS`).
 */
import type { EngineMutation } from "@ohmail/wire";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SEND_ASKS_AFTER_MS } from "@ohmail/client-engine";
import { restartHold } from "@ohmail/app-logic/doors/app-update";
import { setUndoSendWindowForTest, UNDO_SEND_MS } from "@ohmail/app-logic/writing/mail-send";
import { typeInto } from "./fixtures/rich-editor-driver";
import { settleEditor } from "./_first-paint.js";
import { fireEvent, within } from "@testing-library/react";
import { key, letter, letterTo, letterText, letterSubject } from "./_writing-shell.js";
import { navigate } from "./_handoff-steps.js";
import en from "../messages/en.json";
import {
  act,
  actionIn,
  message,
  messageRow,
  NOW,
  mountShell,
  openRegion,
  press,
  replyText,
  stubDom,
  unmountAll,
  waitFor,
  type DraftShell,
} from "./_draft-shell.js";

const WINDOW_MS = 1_000;
const W = en.write;
const WORDS = "Thursday before noon is good.";

beforeEach(() => {
  try {
    window.localStorage.clear();
  } catch {
    /* storage blocked */
  }
  stubDom();
  Element.prototype.animate ??= (() => ({
    cancel() {},
    finished: Promise.resolve(),
  })) as unknown as Element["animate"];
  setUndoSendWindowForTest(WINDOW_MS);
});
afterEach(async () => {
  await unmountAll();
  setUndoSendWindowForTest(null);
});

type Send = Extract<EngineMutation, { kind: "mail_send" }>;
const sends = (s: DraftShell): Send[] => s.sent.filter((m): m is Send => m.kind === "mail_send");
const pause = async (ms: number): Promise<void> => {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
};
/** What the open thread says of sends: the chips and lines of the messages on their way. */
const said = (): string =>
  [...(openRegion()?.querySelectorAll('[role="status"]') ?? [])].map((n) => n.textContent ?? "").join(" | ");
const saidSentAt = (): boolean => {
  const [prefix, suffix] = W.status.sentAt.split("{time}");
  return [...(openRegion()?.querySelectorAll('[role="status"]') ?? [])].some((node) => {
    const line = node.textContent ?? "";
    return line.startsWith(prefix!) && line.endsWith(suffix!) && /[0-9]+:[0-9]{2}/.test(line);
  });
};
const undo = (): HTMLButtonElement | null =>
  [...(openRegion()?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find(
    (b) => b.textContent === W.undo.word,
  ) ?? null;
const onItsWay = (): HTMLElement | null =>
  openRegion()?.querySelector<HTMLElement>("[data-outgoing] [data-read-body]") ?? null;

/** `r`, the Reply key, where no box has the keys. */
async function pressReply(): Promise<void> {
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "r", bubbles: true, cancelable: true }));
  });
  await settleEditor();
}

async function replyPressed(s: DraftShell, words = WORDS): Promise<void> {
  if (replyText() === null) {
    await waitFor(() => messageRow(s.el, "m1") != null, "the row");
    await press(messageRow(s.el, "m1"), "the row");
    await pressReply();
    await waitFor(() => replyText() != null, "the reply editor");
  }
  await act(async () => {
    typeInto(replyText()!, words);
  });
  await settleEditor();
  await press(actionIn(s.el, "Send"), "Send");
  await waitFor(() => onItsWay() != null, "the message in the thread");
}

describe("undo send in the thread", () => {
  it.each([false, true])("shows the reader's card during send at narrow=%s", async (narrow) => {
    stubDom({ narrow });
    const signature = "Kind regards,\nAnna\nSent from ohmail.app";
    const original = "Please confirm the collection day.";
    const s = await mountShell("#/ohbox", [message("m1", { body: original })], [], {
      signatures: { mb1: signature },
    });
    await replyPressed(s);
    const card = openRegion()!.querySelector("[data-outgoing]")!;
    expect(card.querySelector("[data-outgoing-text]")?.textContent).toContain("Sent from ohmail.app");
    expect(card.querySelector("[data-outgoing-text]")?.textContent).toContain("Kind regards,");
    expect(card.querySelector(".oh-messagehead-stamp time")).not.toBeNull();
    expect(card.querySelector('button[aria-haspopup="menu"]')).not.toBeNull();
    expect(card.textContent).toContain(en.message.details);
    expect(card.textContent).toContain(en.mailBody.design);
    const history = [...card.querySelectorAll("button")].find((button) => button.textContent === en.bodyText.show) ?? null;
    expect(history).not.toBeNull();
    expect(card.textContent).not.toContain(original);
    await press(history, en.bodyText.show);
    expect(card.textContent).toContain(original);
    expect(undo()).not.toBeNull();
  }, 45_000);

  it("a pressed reply stands in the thread with Undo, and nothing is handed over inside the window", async () => {
    const s = await mountShell("#/ohbox", [message("m1")]);
    await replyPressed(s);
    expect(onItsWay()!.textContent).toContain(WORDS);
    expect(said()).toContain(W.status.sending);
    expect(undo(), "no Undo beside a send inside its window").not.toBeNull();
    expect(replyText(), "the editor stayed beside the message it became").toBeNull();
    await pause(WINDOW_MS / 2);
    expect(sends(s)).toEqual([]);
  });

  it("keeps the full window after a slow first paint, even across a reconnect", async () => {
    stubDom({ narrow: true });
    const s = await mountShell("#/ohbox", [message("m1")]);
    setUndoSendWindowForTest(null);
    const initial = NOW.getTime();
    const frame = window.requestAnimationFrame.bind(window);
    const waiting: FrameRequestCallback[] = [];
    // Hold the first paint of the button while the device and engine clocks advance.
    const frames = vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) =>
      undo() ? -waiting.push(callback) : frame(callback),
    );
    try {
      await replyPressed(s);
      await waitFor(() => undo() !== null, "Undo ready for paint");
      await pause(UNDO_SEND_MS + 100);
      NOW.setTime(initial + UNDO_SEND_MS + 100);
      await act(async () => {
        window.dispatchEvent(new Event("online"));
      });
      expect(sends(s)).toEqual([]);
      // Drive the last millisecond exactly, independent of scheduling on the test host.
      vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
      await act(async () => {
        for (const paint of waiting.splice(0)) paint(performance.now());
        frames.mockRestore();
        for (const paint of waiting) paint(performance.now());
      });
      await act(async () => {
        NOW.setTime(NOW.getTime() + UNDO_SEND_MS - 1);
        await vi.advanceTimersByTimeAsync(UNDO_SEND_MS - 1);
        expect(undo()).not.toBeNull();
        undo()!.click();
      });
      vi.useRealTimers();
      await waitFor(() => replyText() !== null, "the restored reply");
      expect(replyText()!.textContent).toBe(WORDS);
      await pause(WINDOW_MS);
      expect(sends(s)).toEqual([]);
      expect(s.engine.pendingMutations().filter((p) => p.mutation.kind === "mail_send")).toEqual([]);
    } finally {
      vi.useRealTimers();
      frames.mockRestore();
      NOW.setTime(initial);
    }
  }, 90_000);

  it("left alone it goes once, says Sent with its time, and Undo is gone", async () => {
    const s = await mountShell("#/ohbox", [message("m1")]);
    await replyPressed(s);
    await waitFor(() => sends(s).length === 1, "the send on the wire after its window");
    expect(sends(s)[0]).toMatchObject({ inReplyTo: "m1", body: WORDS, forwardClock: { zone: expect.any(String), locale: expect.any(String) } });
    await waitFor(saidSentAt, "Sent and its time");
    expect(undo()).toBeNull();
    await pause(WINDOW_MS * 2);
    expect(sends(s)).toHaveLength(1);
  });

  it("Undo puts the editor back with the words as written, and nothing is sent then or later", async () => {
    const s = await mountShell("#/ohbox", [message("m1")]);
    await replyPressed(s);
    await press(undo(), "Undo");
    await waitFor(() => replyText() != null, "the reply editor again");
    expect(replyText()!.textContent).toBe(WORDS);
    expect(onItsWay()).toBeNull();
    await pause(WINDOW_MS * 2);
    expect(sends(s)).toEqual([]);
    expect(s.engine.pendingMutations().filter((p) => p.mutation.kind === "mail_send")).toEqual([]);
  });

  it("the key takes it back as the press does", async () => {
    const s = await mountShell("#/ohbox", [message("m1")]);
    await replyPressed(s);
    await act(async () => {
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "z", bubbles: true, cancelable: true }));
    });
    await waitFor(() => replyText() != null, "the reply editor again");
    expect(replyText()!.textContent).toBe(WORDS);
    await pause(WINDOW_MS * 2);
    expect(sends(s)).toEqual([]);
  });

  it("Send, Undo, Send: the words of the second press go once, and the first never", async () => {
    const s = await mountShell("#/ohbox", [message("m1")]);
    await replyPressed(s);
    await press(undo(), "Undo");
    await waitFor(() => replyText() != null, "the reply editor again");
    expect(replyText()!.textContent).toBe(WORDS);
    // The reply is written over, and pressed again.
    await replyPressed(s, "Friday, then.");
    await waitFor(() => sends(s).length === 1, "the second press on the wire");
    await pause(WINDOW_MS * 2);
    expect(sends(s)).toHaveLength(1);
    expect(sends(s)[0]!.body).toBe("Friday, then.");
  });

  it("a reply inside its window, drawn in its thread and on no line, holds a restart until it has gone", async () => {
    const s = await mountShell("#/ohbox", [message("m1")]);
    expect(restartHold()).toBeNull();
    await replyPressed(s);
    // On the device's outbox and not sent: an update that restarted the app now would cut the window short.
    await waitFor(() => restartHold() === "send", "the hold over a send that has not gone", 12);
    expect(sends(s), "the hold came only once the send had left").toEqual([]);
    await waitFor(() => sends(s).length === 1, "the send on the wire after its window");
    await waitFor(() => restartHold() === null, "the hold let go once the reply went");
  });

  it("Reply pressed while the reply waits out its window opens nothing over it, and Undo still stands", async () => {
    const s = await mountShell("#/ohbox", [message("m1")]);
    await replyPressed(s);
    await pressReply();
    expect(replyText(), "an editor opened over a send inside its window").toBeNull();
    expect(onItsWay()!.textContent).toContain(WORDS);
    expect(undo()).not.toBeNull();
    expect(sends(s)).toEqual([]);
  });

  it("once it went, Reply on that letter opens an empty editor at once, in the sent message's place", async () => {
    const s = await mountShell("#/ohbox", [message("m1")]);
    await replyPressed(s);
    await waitFor(saidSentAt, "Sent and its time");
    // The closing beat of the reply that went runs out; its message still says Sent in the thread.
    await pause(900);
    expect(saidSentAt()).toBe(true);
    await pressReply();
    await waitFor(() => replyText() != null, "the next reply's editor", 20);
    expect(replyText()!.textContent).toBe("");
    expect(onItsWay(), "the sent message stood over the next reply").toBeNull();
    expect(sends(s)).toHaveLength(1);
  });

  it("leaving the page inside the window sends at once, and only once", async () => {
    const s = await mountShell("#/ohbox", [message("m1")]);
    await replyPressed(s);
    expect(sends(s)).toEqual([]);
    await act(async () => {
      window.dispatchEvent(new Event("pagehide"));
    });
    await waitFor(() => sends(s).length === 1, "the send on the wire as the page is left", 12);
    await pause(WINDOW_MS * 2);
    expect(sends(s)).toHaveLength(1);
  });

  it("no connection when the window ends: it waits in the thread and says so, and goes once on the reconnect", async () => {
    const s = await mountShell("#/ohbox", [message("m1")]);
    await replyPressed(s);
    s.offline.on = true;
    await waitFor(() => said().includes(W.status.queued), "Not sent yet, on the message", 200);
    expect(undo(), "Undo outlived its window").toBeNull();
    expect(onItsWay()!.textContent).toContain(WORDS);
    expect(sends(s)).toEqual([]);
    s.offline.on = false;
    await act(async () => {
      window.dispatchEvent(new Event("online"));
    });
    await waitFor(() => sends(s).length === 1, "the send on the wire once back", 400);
    await pause(WINDOW_MS);
    expect(sends(s)).toHaveLength(1);
  });

  it("a device that slept through the window: the message asks, and says it waits for the person's choice, not that it is tried", async () => {
    const s = await mountShell("#/ohbox", [message("m1")]);
    await replyPressed(s);
    // The device sleeps inside the window and wakes long after its press: the engine's clock (the fixture's NOW)
    // jumps past the asking age, and the window's timer fires late.
    const pressedAt = NOW.getTime();
    NOW.setTime(pressedAt + SEND_ASKS_AFTER_MS + 60_000);
    try {
      await waitFor(() => said().includes(W.status.asks), "Not sent, waiting for the person's choice, on the message", 200);
      expect(said()).not.toContain(W.status.queued);
      expect(said()).not.toContain(W.status.sending);
      expect(undo(), "Undo outlived its window").toBeNull();
      expect(onItsWay()!.textContent).toContain(WORDS);
      expect(s.engine.waitingSends().filter((w) => w.asks === true)).toHaveLength(1);
      await pause(WINDOW_MS * 2);
      expect(sends(s), "a send that asks went by itself").toEqual([]);
    } finally {
      NOW.setTime(pressedAt);
    }
  }, 30_000);
});

it.each(["button", "keyboard"])(
  "returns directly to Write after Undo by %s and still announces a later resume",
  async (how) => {
    setUndoSendWindowForTest(10000);
    const s = await mountShell("#/ohbox", [message("letter")]);
    await key("c");
    await waitFor(() => !!letterText(s.el), "Write");
    const to = letterTo(s.el)!;
    await act(async () => {
      fireEvent.change(to, { target: { value: ["friend", "example.invalid"].join("@") } });
      fireEvent.keyDown(to, { key: "Enter" });
      fireEvent.change(letterSubject(s.el)!, { target: { value: "Friday" } });
      typeInto(letterText(s.el)!, "Around noon?");
    });
    await press(within(letter(s.el)!).getByRole("button", { name: "Send" }), "Send");
    const undo = () => s.el.querySelector("[data-outgoing]")?.querySelectorAll("button");
    const button = () => Array.from(undo() ?? []).find((b) => b.textContent === en.write.undo.word);
    await waitFor(() => !!button(), "Undo on the outgoing letter");
    if (how === "button") await press(button()!, "Undo");
    else await key("z");
    await waitFor(() => !!letterText(s.el), "returned to Write");
    expect(letterText(s.el)!.textContent).toContain("Around noon?");
    expect(letter(s.el)!.textContent).not.toContain(en.compose.resumedNote);
    await navigate("#/ohbox");
    await waitFor(() => !letter(s.el), "left Write");
    await navigate("#/compose");
    await waitFor(() => !!letter(s.el)?.textContent?.includes(en.compose.resumedNote), "resume notice");
  },
  45000,
);

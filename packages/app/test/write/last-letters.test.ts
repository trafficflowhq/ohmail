/** @vitest-environment jsdom */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { keepLastLetters } from "../../src/write/send/last-letters.js";

/**
 * The desktop's browser engine hands a click over before keys that still wait. Here the keys come one by one, as they
 * do when the app is behind, and the click stands between them.
 */
let sent: string[];
let discarded: number;
let stop: () => void;
const text = () => document.querySelector<HTMLTextAreaElement>("textarea")!;
const send = () => document.querySelector<HTMLButtonElement>("[data-id=send]")!;

beforeEach(() => {
  vi.useFakeTimers();
  document.body.innerHTML =
    '<section><textarea></textarea></section><button data-id="send">Send</button><button data-id="discard">x</button><input>';
  sent = [];
  discarded = 0;
  send().addEventListener("click", () => sent.push(text().value));
  document.querySelector("[data-id=discard]")!.addEventListener("click", () => (discarded += 1));
  stop = keepLastLetters(document.querySelector("section")!);
  text().focus();
});
afterEach(() => {
  stop();
  vi.useRealTimers();
});

const made = <E extends Event>(event: E, at: number): E =>
  Object.defineProperty(event, "timeStamp", { value: at });
/** Presses are made at this moment; a key is made before it (it waited) unless said otherwise. */
const PRESSED_AT = 1_000;
/** One key as the page hears it: it lands where the keyboard is. */
function key(letter: string, madeAt = PRESSED_AT - 10) {
  const at = document.activeElement!;
  at.dispatchEvent(made(new KeyboardEvent("keydown", { key: letter, bubbles: true }), madeAt));
  if (at === text()) text().value += letter;
}
/** A mouse press as a browser runs it: the keyboard moves to the button where nothing stops it. */
function press(on: HTMLElement = send(), detail = 1) {
  const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true, detail });
  if (detail > 0 && on.dispatchEvent(down)) on.focus();
  on.dispatchEvent(made(new MouseEvent("click", { bubbles: true, cancelable: true, detail }), PRESSED_AT));
}

it("sends the letters that come after the press, and once", () => {
  for (const letter of "two b") key(letter);
  press();
  for (const letter of "ooks.") {
    vi.advanceTimersByTime(50);
    key(letter);
  }
  expect(sent).toEqual([]);
  vi.advanceTimersByTime(300);
  expect(sent).toEqual(["two books."]);
  vi.advanceTimersByTime(5_000);
  expect(sent).toHaveLength(1);
});

it("sends once before the page closes while a press waits for the last letters", () => {
  key("a");
  press();
  key("b");
  window.dispatchEvent(new Event("pagehide"));
  expect(sent).toEqual(["ab"]);
  vi.advanceTimersByTime(1_000);
  expect(sent).toHaveLength(1);
});

it("waits for earlier keys when the tab becomes hidden before pagehide", () => {
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  try {
    key("a");
    press();
    setTimeout(() => key("b"), 50);
    document.dispatchEvent(new Event("visibilitychange"));
    vi.advanceTimersByTime(1_000);
    expect(sent).toEqual(["ab"]);
  } finally {
    visibility.mockRestore();
  }
});

it("keeps waiting for earlier keys when the page enters and leaves the back-forward cache", () => {
  key("a");
  press();
  window.dispatchEvent(Object.assign(new Event("pagehide"), { persisted: true }));
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  document.dispatchEvent(new Event("visibilitychange"));
  visibility.mockRestore();
  expect(sent).toEqual([]);
  window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
  key("b");
  vi.advanceTimersByTime(1_000);
  expect(sent).toEqual(["ab"]);
});

it("waits for keys the app needs long for", () => {
  key("o");
  press();
  for (const letter of "ks") {
    vi.advanceTimersByTime(110);
    key(letter);
  }
  vi.advanceTimersByTime(300);
  expect(sent).toEqual(["oks"]);
});

it("sends at once for somebody who had stopped typing", () => {
  key("a");
  vi.advanceTimersByTime(500);
  press();
  expect(sent).toEqual(["a"]);
});

it("a press by the keyboard waits for nothing", () => {
  key("a");
  press(send(), 0);
  expect(sent).toEqual(["a"]);
});

it("two presses while it waits send one letter", () => {
  key("a");
  press();
  vi.advanceTimersByTime(30);
  press();
  vi.advanceTimersByTime(1_000);
  expect(sent).toEqual(["a"]);
});

it("never sends half a sentence, however long the keys take to come", () => {
  key("a");
  press();
  for (let i = 0; i < 80; i += 1) {
    vi.advanceTimersByTime(100);
    key("a");
  }
  expect(sent).toEqual([]);
  vi.advanceTimersByTime(300);
  expect(sent).toEqual(["a".repeat(81)]);
});

it("another button, and Send pressed from elsewhere, stay as they are", () => {
  key("a");
  press(document.querySelector<HTMLElement>("[data-id=discard]")!);
  expect(discarded).toBe(1);
  document.querySelector("input")!.focus();
  key("b");
  press();
  expect(sent).toEqual(["a"]);
});

it("sends nothing where the writing closed meanwhile", () => {
  key("a");
  press();
  stop();
  vi.advanceTimersByTime(1_000);
  expect(sent).toEqual([]);
});

it("a key typed after the press is not part of it: the press goes on ahead of the key", () => {
  key("a");
  press();
  key("b", PRESSED_AT + 80);
  expect(sent).toEqual(["a"]);
  vi.advanceTimersByTime(1_000);
  expect(sent).toHaveLength(1);
});

it("goes on as the click it was, so a double click is still told from two", () => {
  const counts: number[] = [];
  document.addEventListener("click", (event) => counts.push(event.detail), { once: true });
  key("a");
  press(send(), 2);
  vi.advanceTimersByTime(300);
  expect(counts).toEqual([2]);
});

it("finds Send again where the width moved it meanwhile", () => {
  key("a");
  press();
  send().remove();
  const moved = document.createElement("button");
  moved.dataset.sends = "";
  moved.addEventListener("click", () => sent.push("moved: " + text().value));
  document.querySelector("section")!.append(moved);
  vi.advanceTimersByTime(300);
  expect(sent).toEqual(["moved: a"]);
});

it("never presses another kind of Send in the place of the one that went", () => {
  document.body.insertAdjacentHTML("beforeend", '<button data-id="send_done">Send and done</button>');
  const done = document.querySelector<HTMLElement>("[data-id=send_done]")!;
  key("a");
  press(done);
  done.remove();
  vi.advanceTimersByTime(300);
  expect(sent).toEqual([]);
});

it.each([
  ["aria-disabled", "true"],
  ["data-sends", "refused"],
])("a Send that is refused (%s) says so at once and sends nothing written later", (name, value) => {
  let told = 0;
  send().addEventListener("click", () => (told += 1));
  send().setAttribute(name, value);
  key("a");
  press();
  expect(told).toBe(1);
  // The keyboard stayed in the text, and the press is over: it does not come back once there are words.
  expect(document.activeElement).toBe(text());
  send().removeAttribute(name);
  text().value = "new words";
  vi.advanceTimersByTime(1_000);
  expect(told).toBe(1);
});

/** @vitest-environment jsdom */
/**
 * A LETTER'S FILES ARE LOADED AHEAD ONLY WHERE A PERSON RESTS ON IT, over a line that is there and that the device does
 * not ask to spare, in a window they look at. A browser that cannot say whether data is to be saved loads ahead.
 */
import { act, cleanup, render } from "@testing-library/react";
import type { AheadPass, OhmailEngine } from "@ohmail/client-engine";
import { useEffect } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { READ_AHEAD_DWELL_MS, useReadAhead } from "../../src/reader/read-ahead.js";
import { NetworkContext } from "../../src/session/browser-online.js";

let pass: AheadPass | null;
let begun: (string | null)[];
let rechecked: number;
const engine = {
  readAhead: (next: AheadPass | null) => {
    pass = next;
    begun.push(next?.messageId ?? null);
  },
  recheckAhead: () => (rechecked += 1),
} as unknown as OhmailEngine;

beforeEach(() => {
  vi.useFakeTimers();
  pass = null;
  begun = [];
  rechecked = 0;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Reflect.deleteProperty(navigator, "connection");
});

const account = { confirmed: true };
const mayRead = () => account.confirmed;
const read = vi.fn(async () => {});
type Ahead = ReturnType<typeof useReadAhead>;

function Pane({ ahead, id }: { ahead: Ahead; id: string }) {
  useEffect(() => ahead?.(id), [ahead, id]);
  return null;
}
function Window({ ids, may = mayRead }: { ids: readonly string[]; may?: (() => boolean) | undefined }) {
  const ahead = useReadAhead(engine, may, read);
  return ids.map((id, at) => <Pane key={at} ahead={ahead} id={id} />);
}
const rest = (ms = READ_AHEAD_DWELL_MS) => act(() => void vi.advanceTimersByTime(ms));

it("begins once a person rested on the letter, never for one they passed", () => {
  const view = render(<Window ids={["a"]} />);
  rest(READ_AHEAD_DWELL_MS - 1);
  view.rerender(<Window ids={["b"]} />);
  rest(READ_AHEAD_DWELL_MS - 1);
  expect(begun).toEqual([]);
  view.rerender(<Window ids={["b"]} />);
  rest(1);
  expect(begun, "a redraw started the wait over, or the passed letter was read").toEqual(["b"]);
  view.unmount();
  expect(begun).toEqual(["b", null]);
});

it("two panes of one letter are one interest, over when the last goes", () => {
  const view = render(<Window ids={["a", "a"]} />);
  rest();
  expect(begun).toEqual(["a"]);
  view.rerender(<Window ids={["a"]} />);
  expect(begun).toEqual(["a"]);
  view.rerender(<Window ids={[]} />);
  expect(begun).toEqual(["a", null]);
});

it("the next letter's begin is not ended by the one before it leaving late", () => {
  const view = render(<Window ids={["a", "b"]} />);
  rest();
  expect(begun).toEqual(["a", "b"]);
  view.rerender(<Window ids={["b", "b"]} />);
  expect(begun).toEqual(["a", "b"]);
});

it("rests while the device saves data, has no line, is not looked at, or the account is not confirmed", () => {
  const connection = Object.assign(new EventTarget(), { saveData: false });
  Object.defineProperty(navigator, "connection", { configurable: true, value: connection });
  render(<Window ids={["a"]} />);
  rest();
  const may = pass!.may;
  expect(may()).toBe(true);

  connection.saveData = true;
  connection.dispatchEvent(new Event("change"));
  expect(rechecked, "the engine did not hear that data is to be saved").toBe(1);
  expect(may()).toBe(false);
  connection.saveData = false;

  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  window.dispatchEvent(new Event("offline"));
  expect(rechecked).toBe(2);
  expect(may()).toBe(false);
  online.mockReturnValue(true);

  const seen = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  document.dispatchEvent(new Event("visibilitychange"));
  expect(rechecked).toBe(3);
  expect(may()).toBe(false);
  seen.mockReturnValue("visible");

  account.confirmed = false;
  expect(may()).toBe(false);
  account.confirmed = true;
  expect(may()).toBe(true);
});

it("loads ahead where the browser cannot say whether data is to be saved, and follows a shell's own word on the line", () => {
  expect("connection" in navigator).toBe(false);
  let line = true;
  const told = new Set<() => void>();
  const network = {
    read: () => line,
    subscribe: (changed: () => void) => {
      told.add(changed);
      return () => told.delete(changed);
    },
  };
  const view = render(
    <NetworkContext.Provider value={network}>
      <Window ids={["a"]} />
    </NetworkContext.Provider>,
  );
  rest();
  expect(pass!.may()).toBe(true);
  line = false;
  for (const tell of told) tell();
  expect(rechecked).toBe(1);
  expect(pass!.may()).toBe(false);
  view.unmount();
  expect(told.size).toBe(0);
});

it("a window that was not handed the account's word loads nothing ahead", () => {
  function None() {
    return useReadAhead(engine, undefined, read) === undefined ? <p>none</p> : null;
  }
  const view = render(<None />);
  expect(view.getByText("none")).toBeTruthy();
  rest();
  expect(begun).toEqual([]);
});

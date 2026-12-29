/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { forgetQuick } from "@ohmail/app-logic/lists/quick-find";
import { modelOf, mountPlace, sender, type Asked } from "./screener-world.js";
import { saidMatches } from "../../src/screener/list/FoundNone.js";

/**
 * THE WAITING QUEUE PAST THE FIRST PAGE: while senders wait behind "Show more senders", an empty first page must
 * not claim nobody matches, in sight or in speech.
 */

afterEach(() => {
  cleanup();
  forgetQuick();
});

const pageOf = (asks: Asked, over: object = {}) => ({
  available: true,
  loading: false,
  failed: false,
  load: () => (asks.loads = (asks.loads ?? 0) + 1),
  ...over,
});

it("says nobody does not match while the queue holds another page", () => {
  const asks: Asked = { flushes: 0 };
  const waiting = [sender("ada", "Ada Pine")];
  const model = modelOf(asks, {
    waiting,
    waitingCount: 300,
    waitingMore: pageOf(asks),
  });
  const world = mountPlace(model);
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Kiln" } });
  expect(screen.queryByText(/Nothing in the Screener/)).toBeNull();
  expect(saidMatches({ all: model, model, filtering: true, matched: 0, beside: [] })).toBeNull();
  expect(asks.loads).toBeUndefined();
  fireEvent.click(screen.getByRole("button", { name: "Show more senders" }));
  expect(asks.loads).toBe(1);
  world.again(
    modelOf(asks, {
      waiting,
      waitingCount: 300,
      waitingMore: pageOf(asks, { failed: true }),
    }),
  );
  expect(screen.queryByText(/Nothing in the Screener/)).toBeNull();
  expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
});

it("still says nobody matches once the whole queue is read", () => {
  const asks: Asked = { flushes: 0 };
  const model = modelOf(asks, { waiting: [sender("ada", "Ada Pine")], waitingCount: 1 });
  mountPlace(model);
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Kiln" } });
  expect(screen.getByText(/Nothing in the Screener matches .Kiln.\./)).toBeTruthy();
  expect(saidMatches({ all: model, model, filtering: true, matched: 0, beside: [] })).toBe(0);
});

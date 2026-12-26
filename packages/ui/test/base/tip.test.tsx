/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Button, placeTip, TIP_REST_MS } from "../../src/base/index.js";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  /* A key that acts takes the tip away and leaves no neighbour's tip owed. */
  fireEvent.keyDown(document.body, { key: "Escape" });
  cleanup();
  vi.useRealTimers();
});

/** jsdom lays nothing out: each control is handed the box it would stand in. */
function at(control: HTMLElement, left: number) {
  control.getBoundingClientRect = () => new DOMRect(left, 100, 32, 32);
  return control;
}

const tip = () => document.querySelector<HTMLElement>(".oh-tip[data-on]");
const rest = (ms = TIP_REST_MS) => act(() => vi.advanceTimersByTime(ms));

function head() {
  render(
    <>
      <Button kind="quiet" icon="pull" label="Pull new mail" />
      <Button kind="quiet" icon="read" label="Mark all read" title="Mark all 7 read" />
    </>,
  );
  return {
    pull: at(screen.getByRole("button", { name: "Pull new mail" }), 100),
    read: at(screen.getByRole("button", { name: "Mark all read" }), 140),
  };
}

/** A frame: what a neighbour's tip waits, so that a menu the same move opens is seen first. */
const FRAME = 20;

it("comes after a short rest, moves on to a neighbour within a frame, and goes on leaving", () => {
  const { pull, read } = head();
  fireEvent.pointerOver(pull);
  rest(TIP_REST_MS - 20);
  expect(tip()).toBeNull();
  rest(20);
  expect(tip()?.textContent).toBe("Pull new mail");

  fireEvent.pointerOut(pull, { relatedTarget: read });
  fireEvent.pointerOver(read);
  rest(FRAME);
  expect(tip()?.textContent).toBe("Mark all 7 read");

  fireEvent.pointerOut(read, { relatedTarget: document.body });
  expect(tip()).toBeNull();
});

it.each([
  ["a press", (on: HTMLElement) => fireEvent.pointerDown(on)],
  ["Escape", () => fireEvent.keyDown(document.body, { key: "Escape" })],
  ["scrolling", () => fireEvent.scroll(document.body)],
])("goes on %s and does not come back while the pointer stays", (_, leave) => {
  const { read } = head();
  fireEvent.pointerOver(read);
  rest();
  expect(tip()).not.toBeNull();
  leave(read);
  expect(tip()).toBeNull();
  rest(TIP_REST_MS * 3);
  expect(tip()).toBeNull();
});

it("stays while another part of the window scrolls", () => {
  const { read } = head();
  const elsewhere = document.body.appendChild(document.createElement("div"));
  fireEvent.pointerOver(read);
  rest();
  fireEvent.scroll(elsewhere);
  expect(tip()?.textContent).toBe("Mark all 7 read");
  elsewhere.remove();
});

it("leaves the name to the screen reader, is said to nobody, and leaves no title for the system's own", () => {
  const { pull, read } = head();
  fireEvent.pointerOver(read);
  rest();
  expect(screen.getByRole("button", { name: "Mark all read" })).toBe(read);
  expect(tip()?.getAttribute("aria-hidden")).toBe("true");
  expect(pull.hasAttribute("title")).toBe(false);
  expect(read.hasAttribute("title")).toBe(false);
});

it("stands for the keys that walk the controls as for the pointer, and under a finger not at all", () => {
  const { pull } = head();
  fireEvent.keyDown(document.body, { key: "Tab" });
  act(() => pull.focus());
  rest();
  expect(tip()?.textContent).toBe("Pull new mail");
  act(() => pull.blur());
  expect(tip()).toBeNull();
  rest(TIP_REST_MS * 3);

  const touch = new Event("pointerover", { bubbles: true });
  Object.defineProperty(touch, "pointerType", { value: "touch" });
  act(() => void pull.dispatchEvent(touch));
  rest();
  expect(tip()).toBeNull();
});

it("prints the key beside the words as a key, once", () => {
  render(<Button kind="quiet" icon="reply" label="Reply" title="Reply · R" shortcut="r" shortcutHint="R" />);
  const reply = at(screen.getByRole("button", { name: "Reply" }), 100);
  fireEvent.pointerOver(reply);
  rest();
  expect(tip()?.querySelector(".oh-tip-words")?.textContent).toBe("Reply");
  expect(tip()?.querySelector("kbd")?.textContent).toBe("R");
});

it("says one to three words: the first short part, else the name, and never a sentence beside a word", () => {
  render(
    <>
      <Button
        kind="quiet"
        icon="read"
        label="Mark all read"
        tip="Mark all read · Everything here is already read"
      />
      <Button
        kind="quiet"
        icon="shield"
        label="Images blocked"
        title="The images of this letter were not loaded"
      />
      <Button kind="two" title="Only an admin of this account may do that">
        Delete
      </Button>
      <button type="button" data-tip="Tue 10 Nov 2026, 10:00">
        10:00
      </button>
    </>,
  );
  const said = (name: string) => {
    const control = at(screen.getByRole("button", { name }), 100);
    fireEvent.pointerOver(control);
    rest();
    const words = tip()?.querySelector(".oh-tip-words")?.textContent ?? null;
    fireEvent.pointerOut(control, { relatedTarget: document.body });
    rest(TIP_REST_MS * 3);
    return words;
  };
  expect(said("Mark all read")).toBe("Mark all read");
  expect(said("Images blocked")).toBe("Images blocked");
  expect(said("Delete")).toBeNull();
  expect(said("10:00")).toBe("Tue 10 Nov 2026, 10:00");
});

it("does not come up by itself when a key hands the focus on or back", () => {
  const { read } = head();
  fireEvent.keyDown(document.body, { key: "Escape" });
  act(() => read.focus());
  rest(TIP_REST_MS * 9);
  expect(tip()).toBeNull();
});

it("goes with its control when a list draws anew", () => {
  const { unmount } = render(<Button kind="quiet" icon="pull" label="Pull" />);
  fireEvent.pointerOver(at(screen.getByRole("button", { name: "Pull" }), 100));
  rest();
  expect(tip()).not.toBeNull();
  unmount();
  rest(300);
  expect(tip()).toBeNull();
});

it("goes when the window loses the keys, and when a drag starts", () => {
  const { pull } = head();
  fireEvent.pointerOver(pull);
  rest();
  fireEvent.blur(window);
  expect(tip()).toBeNull();
  fireEvent.pointerOver(pull);
  rest();
  expect(tip()).not.toBeNull();
  fireEvent.dragStart(pull);
  expect(tip()).toBeNull();
});

it("comes again after a press that was given up beside the control", () => {
  const { read: button } = head();
  fireEvent.pointerOver(button);
  rest();
  expect(tip()).not.toBeNull();
  fireEvent.pointerDown(button, { buttons: 1 });
  expect(tip()).toBeNull();
  /* Off the control with the button held, let go over nothing, and back. */
  fireEvent.pointerOut(button, { buttons: 1, relatedTarget: document.body });
  fireEvent.pointerUp(document.body);
  rest(TIP_REST_MS * 3);
  expect(tip()).toBeNull();
  fireEvent.pointerOver(button);
  rest();
  expect(tip()).not.toBeNull();
});

it("says its new words while it stands", () => {
  const { rerender } = render(
    <Button kind="quiet" icon="read" label="Mark all read" title="Mark all 7 read" />,
  );
  fireEvent.pointerOver(at(screen.getByRole("button", { name: "Mark all read" }), 100));
  rest();
  rerender(<Button kind="quiet" icon="read" label="Mark all read" title="Mark all 8 read" />);
  rest(300);
  expect(tip()?.textContent).toBe("Mark all 8 read");
});

it("does not stand over the menu that the same move of the pointer opens", () => {
  render(
    <>
      <Button kind="quiet" icon="reply" label="Reply" />
      <Button kind="quiet" icon="more" label="More" opens="menu" expanded={false} />
    </>,
  );
  const reply = at(screen.getByRole("button", { name: "Reply" }), 100);
  const more = at(screen.getByRole("button", { name: "More" }), 140);
  fireEvent.pointerOver(reply);
  rest();
  fireEvent.pointerOut(reply, { relatedTarget: more });
  fireEvent.pointerOver(more);
  more.setAttribute("aria-expanded", "true");
  rest(FRAME);
  expect(tip()).toBeNull();
});

it("takes a sign-only button's own name where it was handed no tip, and none for a button that shows its word", () => {
  render(
    <>
      <button type="button" aria-label="Close">
        <svg />
      </button>
      <button type="button">Archive</button>
    </>,
  );
  const close = at(screen.getByRole("button", { name: "Close" }), 100);
  /* Its sign is drawn: jsdom draws nothing by itself. */
  close.querySelector("svg")!.getClientRects = () => [new DOMRect(0, 0, 16, 16)] as unknown as DOMRectList;
  fireEvent.pointerOver(close);
  rest();
  expect(tip()?.textContent).toBe("Close");
  fireEvent.pointerOut(close, { relatedTarget: document.body });
  rest(TIP_REST_MS * 3);

  fireEvent.pointerOver(at(screen.getByRole("button", { name: "Archive" }), 140));
  rest();
  expect(tip()).toBeNull();
});

it("stands beside its control, never on it, and within the window at every edge", () => {
  const room = { width: 400, height: 300 };
  const size = { width: 120, height: 26 };
  const box = (left: number, top: number, width = 32, height = 32) => ({
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
  });
  const apart = (control: ReturnType<typeof box>, prefer?: "right") => {
    const place = placeTip(control, size, room, prefer);
    const within =
      place.left >= 0 &&
      place.top >= 0 &&
      place.left + size.width <= room.width &&
      place.top + size.height <= room.height;
    const on =
      place.left < control.right &&
      place.left + size.width > control.left &&
      place.top < control.bottom &&
      place.top + size.height > control.top;
    return { side: place.side, within, on };
  };
  expect(apart(box(184, 140))).toEqual({ side: "above", within: true, on: false });
  expect(apart(box(184, 4))).toEqual({ side: "below", within: true, on: false });
  expect(apart(box(2, 140))).toEqual({ side: "above", within: true, on: false });
  expect(apart(box(366, 266))).toEqual({ side: "above", within: true, on: false });
  expect(apart(box(8, 140), "right")).toEqual({ side: "right", within: true, on: false });
  expect(apart(box(360, 140), "right")).toEqual({ side: "left", within: true, on: false });
  /* The side asked for lies on the button beside it: the next free one is taken. */
  const over = box(100, 100, 200, 30);
  const on = (
    place: { left: number; right: number; top: number; bottom: number },
    ...others: (typeof over)[]
  ) =>
    others.find(
      (o) => place.left < o.right && place.right > o.left && place.top < o.bottom && place.bottom > o.top,
    ) ?? null;
  expect(placeTip(box(184, 140), size, room, "above", null, (place) => on(place, over)).side).toBe("below");
});

it("steps past the neighbours to the nearest free place where every side of its control is taken", () => {
  const room = { width: 1280, height: 768 };
  const size = { width: 84, height: 26 };
  const at = (left: number, top: number, right: number, bottom: number) => ({
    left,
    top,
    right,
    bottom,
    width: right - left,
    height: bottom - top,
  });
  /* The foot of the rail: a long entry above, the tools side by side, the window's edge below. */
  const control = at(79, 708, 111, 740);
  const others = [at(12, 664, 208, 704), at(12, 624, 208, 662), at(41, 708, 73, 740), at(117, 708, 149, 740)];
  const blocks = (place: { left: number; right: number; top: number; bottom: number }) =>
    others.find(
      (o) => place.left < o.right && place.right > o.left && place.top < o.bottom && place.bottom > o.top,
    ) ?? null;
  const stands = placeTip(control, size, room, "above", null, blocks);
  const place = at(stands.left, stands.top, stands.left + size.width, stands.top + size.height);
  expect(blocks(place)).toBeNull();
  expect([stands.side, stands.left]).toEqual(["right", 155]);
  /* The plus of the calendar's head: a column of others under it, the grid beside it. It slides along its own edge
     into the grid, and never down the column. */
  const plus = at(16, 72, 72, 128);
  const day = at(76, 60, 200, 98);
  const column = [at(16, 132, 72, 176), at(16, 180, 72, 224), day];
  const inColumn = (place: { left: number; right: number; top: number; bottom: number }) =>
    column.find(
      (o) => place.left < o.right && place.right > o.left && place.top < o.bottom && place.bottom > o.top,
    ) ?? null;
  const beside = placeTip(plus, size, room, "below", null, inColumn);
  expect([beside.side, beside.left, beside.top]).toEqual(["right", 78, 104]);
  /* With no room anywhere near, it stands beside its control all the same. */
  expect(placeTip(control, size, room, "above", null, () => at(0, 0, 1280, 768)).side).toBe("above");
});

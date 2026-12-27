/** @vitest-environment jsdom */
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useStandingRead } from "../../src/settings/standing-read.js";

vi.mock("../../src/frame/FrameRoot.js", () => {
  const element = { current: document.body };
  return { useFrameElement: () => element };
});

type Asked = { owner: string; answer: () => void; fail: () => void };
let asked: Asked[] = [];
let kept: string[] = [];
let heard: (() => void) | null = null;
const watch = (changed: () => void) => {
  heard = changed;
  return () => void (heard = null);
};

function Entry({ owner }: { readonly owner: string | null }) {
  useStandingRead(
    owner,
    (account) =>
      new Promise((resolve, reject) => {
        const n = asked.length + 1;
        asked.push({
          owner: account,
          answer: () => resolve(() => void kept.push(`${account} ${n}`)),
          fail: () => reject(new Error("unread")),
        });
      }),
    watch,
  );
  return null;
}
const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const back = () => act(() => void window.dispatchEvent(new Event("focus")));
const last = () => asked[asked.length - 1]!;
const answer = async (read = last()) => {
  read.answer();
  await pass(0);
};
const fail = async () => {
  last().fail();
  await pass(0);
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  asked = [];
  kept = [];
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("reads once more for each return, not for each of its two signals", async () => {
  render(<Entry owner="one" />);
  await answer();
  await pass(5_000);
  back();
  await answer();
  await pass(5);
  act(() => void document.dispatchEvent(new Event("visibilitychange")));
  expect(asked).toHaveLength(2);
  await pass(60_000);
  expect(asked).toHaveLength(2);
});

it("a return during a read waits for that read and keeps its answer", async () => {
  render(<Entry owner="one" />);
  await pass(5_000);
  back();
  expect(asked).toHaveLength(1);
  await answer();
  expect(asked).toHaveLength(1);
  expect(kept).toEqual(["one 1"]);
});

it("tries a failed read again and stops after three in a row", async () => {
  render(<Entry owner="one" />);
  for (let n = 0; n < 6; n += 1) {
    await fail();
    await pass(20_000);
  }
  expect(asked).toHaveLength(4);
  back();
  await answer();
  back();
  await pass(5_000);
  back();
  await fail();
  await pass(20_000);
  expect(asked).toHaveLength(7);
});

it("a change ends the wait of a failure, and its own answer is kept", async () => {
  render(<Entry owner="one" />);
  await fail();
  await pass(5_000);
  act(() => heard?.());
  expect(asked).toHaveLength(2);
  await pass(60_000);
  expect(asked).toHaveLength(2);
  await answer();
  expect(kept).toEqual(["one 2"]);
});

it("a change heard during a read is read after it", async () => {
  render(<Entry owner="one" />);
  act(() => heard?.());
  act(() => heard?.());
  expect(asked).toHaveLength(1);
  await answer();
  expect(asked).toHaveLength(2);
  await answer();
  expect(asked).toHaveLength(2);
  expect(kept).toEqual(["one 1", "one 2"]);
});

it("drops the answer of an account that no longer stands", async () => {
  const { rerender } = render(<Entry owner="one" />);
  const first = last();
  rerender(<Entry owner="two" />);
  await answer(first);
  expect(kept).toEqual([]);
  await answer();
  expect(kept).toEqual(["two 2"]);
  rerender(<Entry owner={null} />);
  back();
  await pass(60_000);
  expect(asked).toHaveLength(2);
  expect(heard).toBeNull();
});

/** @vitest-environment jsdom */
import { expect, it, vi } from "vitest";
import type { Bridge } from "../web/src/bridge";
import { phoneSignals } from "../web/src/signals";

function capture() {
  const request = vi.fn().mockResolvedValue({});
  let send!: (event: object) => void;
  const bridge = { request, on: (listener: typeof send) => { send = listener; } } as unknown as Bridge;
  const signals = phoneSignals(bridge, {
    posture: { folds: [], hasFold: false }, insets: { top: 0, right: 0, bottom: 0, left: 0 },
    keyboard: { height: 0 }, online: true,
  }, () => 0);
  return { send, signals };
}

it("a view that renews its subscription once during the call is told once and reads the new fact", () => {
  const { send, signals } = capture();
  const seen: boolean[] = [];
  let stop: () => void = () => {};
  const changed = () => {
    seen.push(signals.posture.read().hasFold);
    // The view renews once: out and back in during the very call.
    if (seen.length === 1) { stop(); stop = signals.posture.subscribe(changed); }
  };
  stop = signals.posture.subscribe(changed);
  send({ type: "posture", reading: { folds: [], hasFold: true } });
  expect(seen).toEqual([true]);
  send({ type: "posture", reading: { folds: [], hasFold: false } });
  expect(seen).toEqual([true, false]);
});

it("a wake that renews its subscription once hears each why once, and silence after leaving", () => {
  const { send, signals } = capture();
  const heard: string[] = [];
  let stop: () => void = () => {};
  const woke = (why: "foreground" | "push") => {
    heard.push(why);
    if (heard.length === 1) { stop(); stop = signals.wake.subscribe(woke); }
  };
  stop = signals.wake.subscribe(woke);
  send({ type: "wake", why: "foreground" });
  send({ type: "wake", why: "push" });
  expect(heard).toEqual(["foreground", "push"]);
  stop();
  send({ type: "wake", why: "push" });
  expect(heard).toEqual(["foreground", "push"]);
});
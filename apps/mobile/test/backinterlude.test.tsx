/** @vitest-environment jsdom */
/**
 * A menu that opens while the back press is still being settled: the exit order must not land underneath it.
 * The automatic exit path keeps the page open when a layer counts itself after the press but before the
 * first acknowledgement completes; the next Back belongs to that layer.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { useOpenLayer } from "@ohmail/ui/base";
import type { Bridge } from "../web/src/bridge";
import { phoneSignals } from "../web/src/signals";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function Layer({ onClose }: { onClose: () => void }) {
  useOpenLayer(true, onClose);
  return null;
}

/** The bridge with an accepting native end, recording what it was told and the body's state at each answer. */
function harness() {
  const took: Array<string | boolean> = [];
  const inertAtAnswer: boolean[] = [];
  const request = vi.fn((_verb: string, payload: { took?: string | boolean }) => {
    if ("took" in payload) {
      took.push(payload.took!);
      inertAtAnswer.push(document.body.hasAttribute("inert"));
    }
    return Promise.resolve({ accepted: true });
  });
  let send!: (event: object) => void;
  const bridge = { request, on: (listener: typeof send) => { send = listener; } } as unknown as Bridge;
  phoneSignals(bridge, {
    posture: { folds: [], hasFold: false }, insets: { top: 0, right: 0, bottom: 0, left: 0 },
    keyboard: { height: 0 }, online: true,
  }, () => 0);
  return { send, took, inertAtAnswer };
}

let root: Root | null = null;
afterEach(() => {
  act(() => { root?.unmount(); });
  root = null;
  document.body.innerHTML = "";
});

it("keeps the page open when a layer counts itself while the first acknowledgement is on its way", async () => {
  const { send, took, inertAtAnswer } = harness();
  const close = vi.fn();
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => {
    send({ type: "ask", what: "back", askId: 1 });
    root?.render(createElement(Layer, { onClose: close }));
  });
  await act(async () => {});
  expect(took).toEqual(["held", "prepare", false, true]);
  expect(close).not.toHaveBeenCalled();
  expect(inertAtAnswer).toEqual([false, false, false, false]);
  expect(document.body.hasAttribute("inert")).toBe(false);
});

it("orders the exit on a clear page and releases the body once native accepts it", async () => {
  const { send, took, inertAtAnswer } = harness();
  act(() => { send({ type: "ask", what: "back", askId: 2 }); });
  await act(async () => {});
  expect(took).toEqual(["held", "prepare", false, "discard"]);
  expect(inertAtAnswer.at(-1)).toBe(true);
  expect(document.body.hasAttribute("inert")).toBe(false);
});
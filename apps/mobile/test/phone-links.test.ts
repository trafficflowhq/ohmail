/** @vitest-environment jsdom */
import { expect, it, vi } from "vitest";
import type { Bridge } from "../web/src/bridge";
import { phoneSignals } from "../web/src/signals";

it.each(["http", "https"])("returns the held %s press to the native browser once", (scheme) => {
  const request = vi.fn().mockResolvedValue({ opened: true });
  let send!: (event: object) => void;
  const bridge = { request, on: (listener: typeof send) => { send = listener; } } as unknown as Bridge;
  const signals = phoneSignals(bridge, {
    posture: { folds: [], hasFold: false }, insets: { top: 0, right: 0, bottom: 0, left: 0 },
    keyboard: { height: 0 }, online: true,
  }, () => 0);
  for (const url of ["javascript:void(0)", "data:,text", "file:///tmp", "ohmail:home"]) {
    send({ type: "linkAsk", token: "other", url });
  }
  send({ type: "mailto", url: "mailto:?subject=Write" });
  expect(signals.linkIn.take()?.subject).toBe("Write");
  send({ type: "linkAsk", token: "pressed", url: `${scheme}://example.test/path` });
  expect(request.mock.calls).toEqual([["linkAskOpen", { token: "pressed" }]]);
});

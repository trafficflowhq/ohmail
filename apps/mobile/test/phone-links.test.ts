/** @vitest-environment jsdom */
import { expect, it, vi } from "vitest";
import type { Bridge } from "../web/src/bridge";
import { interceptLinkClicks } from "@ohmail/app-logic/session/open-external";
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

it("calls the number a person read and pressed, and none that stands behind other words", () => {
  const request = vi.fn().mockResolvedValue({ opened: true });
  let send!: (event: object) => void;
  const bridge = { request, on: (listener: typeof send) => { send = listener; } } as unknown as Bridge;
  phoneSignals(bridge, {
    posture: { folds: [], hasFold: false }, insets: { top: 0, right: 0, bottom: 0, left: 0 },
    keyboard: { height: 0 }, online: true,
  }, () => 0);
  const stop = interceptLinkClicks(document, { trustSameOrigin: true, write: () => {} });
  document.body.innerHTML = `<a href="tel:+41795550113">+41 (0)79 555 01 13</a><a href="tel:+19005550199">Call us</a>`;
  const [seen, hidden] = Array.from(document.querySelectorAll("a"));
  const press = (link: HTMLAnchorElement) => link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  try {
    expect(press(seen!)).toBe(true);
    send({ type: "linkAsk", token: "seen", url: "tel:+41795550113" });
    expect(press(hidden!)).toBe(false);
    send({ type: "linkAsk", token: "hidden", url: "tel:+19005550199" });
    send({ type: "linkAsk", token: "again", url: "tel:+41795550113" });
    expect(request.mock.calls).toEqual([["linkAskOpen", { token: "seen" }]]);
  } finally {
    stop();
  }
});

it("presses a number whose words hold the letter's own spaces, and refuses a shorter href", () => {
  const request = vi.fn().mockResolvedValue({ opened: true });
  let send!: (event: object) => void;
  const bridge = { request, on: (listener: typeof send) => { send = listener; } } as unknown as Bridge;
  phoneSignals(bridge, {
    posture: { folds: [], hasFold: false }, insets: { top: 0, right: 0, bottom: 0, left: 0 },
    keyboard: { height: 0 }, online: true,
  }, () => 0);
  const stop = interceptLinkClicks(document, { trustSameOrigin: true, write: () => {} });
  document.body.innerHTML =
    `<a href="tel:+49305550123456">+49 30 5550 1234\u00A056</a><a href="tel:+493055501234">+49 30 5550 1234\u00A056</a>`;
  const [whole, short] = Array.from(document.querySelectorAll("a"));
  const press = (link: HTMLAnchorElement) => link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  try {
    expect(press(whole!)).toBe(true);
    send({ type: "linkAsk", token: "whole", url: "tel:+49305550123456" });
    expect(press(short!)).toBe(false);
    send({ type: "linkAsk", token: "short", url: "tel:+493055501234" });
    expect(request.mock.calls).toEqual([["linkAskOpen", { token: "whole" }]]);
  } finally {
    stop();
  }
});

/** @vitest-environment jsdom */
import { expect, it } from "vitest";
import { pressCall, takeCall } from "../src/session/call-link";

it("keeps a confirmed press when the browser hands back the lowercased tel address", () => {
  const anchor = document.createElement("a");
  anchor.setAttribute("href", "TEL:+41795550113");
  anchor.textContent = "+41 (0)79 555 01 13";
  expect(pressCall(anchor)).toBe(true);
  expect(takeCall(anchor.href)).toBe(true);
  expect(takeCall(anchor.href)).toBe(false);
});

it("keeps a confirmed press when the browser hands back a capitalised tel address", () => {
  const anchor = document.createElement("a");
  anchor.setAttribute("href", "Tel:+41795550113");
  anchor.textContent = "+41 (0)79 555 01 13";
  expect(pressCall(anchor)).toBe(true);
  expect(takeCall(anchor.href)).toBe(true);
  expect(takeCall(anchor.href)).toBe(false);
});

it("refuses a changed number and clears the press for the original address", () => {
  const anchor = document.createElement("a");
  anchor.setAttribute("href", "tel:+41795550113");
  anchor.textContent = "+41 (0)79 555 01 13";
  expect(pressCall(anchor)).toBe(true);
  expect(takeCall("tel:+41795550114")).toBe(false);
  expect(takeCall("tel:+41795550113")).toBe(false);
});

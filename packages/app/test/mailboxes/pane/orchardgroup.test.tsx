/** @vitest-environment jsdom */
import { act, cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NOW, drawPane, fakePane, ok, row } from "./support.js";

/**
 * THE OPENED ROW'S DETAILS GROUP names the mailbox the way the row itself does: the domain as a human
 * reads it, not the stored A-label. The group's aria-label and the row button must never disagree.
 */
const settle = (): Promise<void> => act(async () => {});
const ALLOWED = ok({ emailVerified: true, access: null });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("the opened row's group name", () => {
  it.each([
    ["team@xn--bcher-kva.example", "team@bücher.example"],
    ["team@plain.example", "team@plain.example"],
  ])("the group of %s is named %s", async (address, expected) => {
    const pane = fakePane({ list: [ok([row("mbx-a", address)])], allowance: [ALLOWED] });
    drawPane(pane.wire, { opened: "mbx-a" });
    await settle();
    const re = new RegExp(expected.replace(/\./g, "\\."));
    expect(screen.getByRole("group", { name: expected })).toBeTruthy();
    expect(screen.getByRole("button", { name: re })).toBeTruthy();
  });
});

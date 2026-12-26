/** @vitest-environment jsdom */
import { forgetQuick } from "@ohmail/app-logic/lists/quick-find";
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { modelOf, mountPlace, sender, type Asked } from "./screener-world.js";

/**
 * Both letters that failed the sender check are tab stops by their own keys: the second is opened with Enter while
 * neither is open, and no decision follows.
 */

let asked: Asked;
beforeEach(() => {
  asked = { flushes: 0 };
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
});
afterEach(() => {
  forgetQuick();
  cleanup();
});

const waiting = [sender("lena", "Lena Hart")];
const failed = [
  { id: "f1", from: waiting[0]!.from, subject: "One", time: "08:00", mailboxId: "mb", own: false },
  { id: "f2", from: waiting[0]!.from, subject: "Two", time: "08:00", mailboxId: "mb", own: false },
];
const failedRow = (name: RegExp) =>
  within(screen.getByRole("list", { name: "Messages that failed the sender check" })).getByRole("button", {
    name,
  });

describe("reaching each failed sender check by keyboard", () => {
  it("each failed letter is a tab stop before either is opened", () => {
    mountPlace(modelOf(asked, { waiting, waitingCount: 1, failedAtGate: failed as never }));
    const first = failedRow(/One$/);
    const second = failedRow(/Two$/);
    expect(first.tabIndex).toBe(0);
    expect(second.tabIndex).toBe(0);
  });

  it("Enter on the second opens only it, the first stays tabbable, and no decision follows", () => {
    mountPlace(modelOf(asked, { waiting, waitingCount: 1, failedAtGate: failed as never }));
    const first = failedRow(/One$/);
    const second = failedRow(/Two$/);
    second.focus();
    fireEvent.keyDown(second, { key: "Enter" });
    expect(second.getAttribute("aria-current")).toBe("true");
    expect(first.getAttribute("aria-current")).not.toBe("true");
    expect(first.tabIndex).toBe(0);
    expect(asked.decided).toBeUndefined();
    expect(asked.filedFailed).toBeUndefined();
  });
});

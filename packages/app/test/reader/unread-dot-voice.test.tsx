/** @vitest-environment jsdom */
import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { letter, mountReader } from "./support/mail.js";

/**
 * THE HIDDEN UNREAD WORD ON EITHER LOOK: a screen reader hears "Unread" once on an unread letter, whether the column
 * shows the tint or the dot. The dot lives in an avatar the screen reader never sees, so the word stands beside it.
 */

function wrapperOf(id: string): HTMLElement {
  const wrapper = document.querySelector(`[data-conv-id="${id}"]`);
  if (!(wrapper instanceof HTMLElement)) throw new Error("no letter wrapper");
  return wrapper;
}

beforeEach(() => {
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
});
afterEach(() => {
  cleanup();
});

describe("the unread word on the letter", () => {
  it("an unread letter says Unread in a hidden word inside its wrapper, not inside anything hidden", () => {
    mountReader({ letters: [letter("m1", { unread: true })], open: "m1" });
    const wrapper = wrapperOf("m1");
    const unreadWords = [...wrapper.querySelectorAll("span.oh-vh")].filter(
      (s) => s.textContent === "Unread" && !s.closest("[aria-hidden]"),
    );
    expect(unreadWords).toHaveLength(1);
  });

  it("a read letter shows no Unread word in its wrapper", () => {
    mountReader({ letters: [letter("m1", { unread: false })], open: "m1" });
    const wrapper = wrapperOf("m1");
    expect(
      [...wrapper.querySelectorAll("span")].filter((s) => s.textContent === "Unread"),
      "a read letter said Unread",
    ).toHaveLength(0);
  });
});

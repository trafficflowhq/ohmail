/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
import { createElement as h } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { SaidTrail } from "../../src/text/Said.js";

/*
 * THE LINE OF ANSWERS ABOVE A SETUP SENTENCE WRAPS LIKE ANY SENTENCE. With eight mailboxes connected, "My mailboxes
 * are …" is longer than its column; held on one line it ran past the right edge of the screen and was cut. Only its
 * last word stays with the dot, as every sentence's does.
 */

afterEach(cleanup);

const LONG =
  "My mailboxes are ada@northwind.test, ines@lisboa.test, huge@northwind.test and slow@northwind.test";

describe("SaidTrail", () => {
  it("lets a long trail wrap, keeping only its last word with the dot", () => {
    const { container } = render(h(SaidTrail, { text: LONG }));
    const unbroken = [...container.querySelectorAll<HTMLElement>(".oh-nowrap")].map(
      (e) => e.textContent ?? "",
    );
    expect(container.textContent).toContain(LONG);
    expect(unbroken, "the whole trail was held on one line").toEqual(["slow@northwind.test"]);
  });
});

/** @vitest-environment jsdom */
/**
 * A domain hyphen holds the whole letter after it, even one outside the basic plane. Splitting the domain at the
 * hyphen by code units would end the held piece on a lone high surrogate and start the next text on the low one,
 * so the rendered markup no longer serializes back to the address. The held piece and the text after it must each
 * be whole letters, and the copied text must still be the address unchanged.
 */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { AddressText } from "../../src/mail/AddressText.js";

afterEach(cleanup);

function heldAndNext(container: HTMLElement) {
  const held = container.querySelector<HTMLElement>(".oh-address-held");
  expect(held, "the hyphen piece is held").not.toBeNull();
  return { held: held!, next: held!.nextSibling };
}

describe("a domain hyphen holds a letter beyond the basic plane whole", () => {
  it("holds the hyphen with the whole letter after it and leaves the rest of the domain whole", () => {
    const address = `lab@lab-\u{20BB7}.test`;
    const { container } = render(<AddressText address={address} />);
    const { held, next } = heldAndNext(container);
    expect(held.textContent).toBe("-\u{20BB7}");
    expect(next).not.toBeNull();
    expect((next as Text).textContent).toBe(".test");
    expect(container.querySelector(".oh-address")?.textContent).toBe(address);
  });

  it("still holds an ordinary letter after the hyphen, unchanged by the rerender", () => {
    const address = `lab@lab-west.test`;
    const { container, rerender } = render(<AddressText address={address} />);
    let { held, next } = heldAndNext(container);
    expect(held.textContent).toBe("-w");
    expect((next as Text).textContent).toBe("est.test");
    expect(container.querySelector(".oh-address")?.textContent).toBe(address);

    rerender(<AddressText address={address} />);
    ({ held, next } = heldAndNext(container));
    expect(held.textContent).toBe("-w");
    expect((next as Text).textContent).toBe("est.test");
    expect(container.querySelector(".oh-address")?.textContent).toBe(address);
  });
});

/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { TickList, type TickPerson } from "@ohmail/ui/mail";

afterEach(cleanup);

/**
 * ONE HANDLE, NOT TWO: when a person's name is only their address, the row's checkbox must not say the address
 * twice (once as the name, once as the line below it). It says the address once, with the count in words.
 */
describe("TickList where the name is the address", () => {
  const address = `sam@${"example.invalid"}`;
  const withHandle = (person: Partial<TickPerson> & Pick<TickPerson, "name">) => (
    <TickList figure="1" words="people" label="People" people={[{ id: "a", address, on: true, ...person }]} />
  );

  it("names the checkbox the address once, with the count in words, or the address alone without one", () => {
    const { rerender } = render(withHandle({ name: address, count: "2×", said: "2 messages" }));
    expect(screen.getByRole("checkbox", { name: `${address} 2 messages` })).toBeTruthy();
    rerender(withHandle({ name: address }));
    expect(screen.getByRole("checkbox", { name: address })).toBeTruthy();
  });

  it("keeps the spoken form when the name is its own, a name beside the count and the address", () => {
    const { rerender } = render(withHandle({ name: address, count: "2×", said: "2 messages" }));
    rerender(withHandle({ name: "Sam", count: "2×", said: "2 messages" }));
    const box = screen.getByRole("checkbox", { name: /^Sam 2 messages sam@\s*example\.invalid$/ });
    expect(box.getAttribute("aria-checked")).toBe("true");
  });
});

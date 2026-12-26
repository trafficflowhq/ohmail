/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { TickList, type TickPerson } from "@ohmail/ui/mail";

afterEach(cleanup);

describe("a review row keeps the address verbatim", () => {
  const list = (address: string) => (
    <TickList
      figure="1"
      words="people"
      label="People"
      people={[{ id: "a", name: "Sam", address, on: false } as TickPerson]}
    />
  );

  it("keeps repeated underscores in the address, shows one break after the @, and names the checkbox by them", () => {
    const { container } = render(list("a_____b@example.invalid"));
    const preview = container.querySelector(".oh-row-preview");
    expect(preview?.textContent).toBe("a_____b@example.invalid");
    expect(preview?.querySelectorAll("wbr").length).toBe(1);
    expect(screen.getByRole("checkbox", { name: /a_____b@/ })).toBeTruthy();
  });

  it("keeps a plain local part unchanged", () => {
    const { container, rerender } = render(list("a_____b@example.invalid"));
    expect(container.querySelector(".oh-row-preview")?.textContent).toBe("a_____b@example.invalid");
    rerender(list("sam@example.invalid"));
    const preview = container.querySelector(".oh-row-preview");
    expect(preview?.textContent).toBe("sam@example.invalid");
    expect(preview?.querySelectorAll("wbr").length).toBe(1);
    expect(screen.getByRole("checkbox", { name: /sam@/ })).toBeTruthy();
  });
});

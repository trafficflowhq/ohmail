/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { ContactCardHeader } from "../../src/mail/Reading/ContactCard.js";

afterEach(cleanup);

it("prints a nameless sender's address twice but exposes it once", () => {
  const { getAllByText } = render(
    <ContactCardHeader lead={null} title="orders@example.org" note="orders@example.org" />,
  );
  const copies = getAllByText("orders@example.org");
  expect(copies).toHaveLength(2);
  expect(copies[0]!.closest('[aria-hidden="true"]')).toBeNull();
  expect(copies[1]!.closest('[aria-hidden="true"]')).not.toBeNull();
});

it("keeps the name and its address both exposed when they differ", () => {
  const { getAllByText, getByRole, rerender } = render(
    <ContactCardHeader lead={null} title="orders@example.org" note="orders@example.org" />,
  );
  rerender(<ContactCardHeader lead={null} heading title="Orders" note="orders@example.org" />);
  const heading = getByRole("heading", { level: 3, name: "Orders" });
  expect(heading.closest('[aria-hidden="true"]')).toBeNull();
  const address = getAllByText("orders@example.org")[0]!;
  expect(address.closest('[aria-hidden="true"]')).toBeNull();
});

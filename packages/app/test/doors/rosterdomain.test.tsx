/** @vitest-environment jsdom */
/**
 * The roster sheet reads a mailbox the way the chooser reads it: a stored punycode domain is shown decoded, the rest
 * of the address stays as written, and the tag stays on the row.
 */
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { MailboxRows } from "../../src/doors/stage/MailboxRows.js";

afterEach(cleanup);

const row = {
  id: "one",
  address: `Box@xn--bcher-kva.example`,
  tag: "Connected",
};

const plainRow = {
  id: "two",
  address: `Box@example.test`,
  tag: "Reader",
};

describe("the mailbox roster sheet", () => {
  it("shows a stored punycode domain decoded, local part and tag unchanged", () => {
    render(<MailboxRows rows={[row]} />);
    const groups = screen.getAllByRole("group");
    expect(groups).toHaveLength(1);
    const name = groups[0].getAttribute("aria-labelledby");
    expect(name).not.toBeNull();
    const label = document.getElementById(name as string);
    expect(label?.textContent).toContain("Box@");
    expect(label?.textContent).toContain("bücher.example");
    expect(label?.textContent).not.toContain("xn--");
    const group = within(groups[0]);
    expect(group.getByText("Connected")).toBeTruthy();
  });

  it("shows an address that needs no decoding as it is stored", () => {
    render(<MailboxRows rows={[plainRow]} />);
    const groups = screen.getAllByRole("group");
    expect(groups).toHaveLength(1);
    const name = groups[0].getAttribute("aria-labelledby");
    expect(name).not.toBeNull();
    const label = document.getElementById(name as string);
    expect(label?.textContent).toContain("Box@example.test");
    const group = within(groups[0]);
    expect(group.getByText("Reader")).toBeTruthy();
  });
});

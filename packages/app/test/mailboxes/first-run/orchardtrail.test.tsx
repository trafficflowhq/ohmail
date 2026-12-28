/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
import type { ComponentProps, ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { displayAddress } from "@ohmail/app-logic/text/idn";
import { MailboxStep } from "../../../src/mailboxes/first-run/MailboxStep.js";

vi.mock("../../../src/mailboxes/connect/index.js", () => ({
  ConnectForm: ({ page }: { page: (a: unknown, b: unknown, c: unknown) => ReactNode }): ReactNode =>
    page(null, null, null),
}));
vi.mock("../../../src/frame/index.js", () => ({ useFrame: () => ({ commands: {}, host: {} }) }));
vi.mock("../../../src/host/index.js", () => ({ NONE: "none", panesOf: () => ({}) }));
vi.mock("../../../src/text/index.js", () => ({ useLocale: () => "en" }));
vi.mock("../../../src/mailboxes/first-run/parts.js", () => ({
  Next: () => null,
  StepForm: () => null,
  leadOf: () => "",
  refusalOf: () => null,
  stepTop: () => ({}),
}));

const say = (key: string, values?: { addresses: string }): string =>
  key === "onboarding.providerExisting" && values ? values.addresses : key;

function addressOf(local: string, domain: string): string {
  return [local, domain].join("@");
}

function rowsOf(): { id: string; address: string }[] {
  return [
    { id: "row-birch", address: addressOf("birch", "xn--bcher-kva.example") },
    { id: "row-oak", address: addressOf("oak", "example.org") },
  ];
}

function stepProps(add: boolean): ComponentProps<typeof MailboxStep> {
  return {
    refreshing: false,
    run: { facts: { mailbox: null }, mailbox: null, acts: {}, add, rows: rowsOf() },
    slots: {},
    connect: {},
    say,
  } as unknown as ComponentProps<typeof MailboxStep>;
}

afterEach(cleanup);

describe("the add step names existing mailboxes as they read", () => {
  it("the existing-address trail decodes the domain, keeping order and the list format", () => {
    render(<MailboxStep {...stepProps(true)} />);
    const expected = new Intl.ListFormat("en").format(rowsOf().map((row) => displayAddress(row.address)));
    expect(document.querySelector(".way-said-trail")?.textContent).toContain(expected);
  });

  it("rerendered without the add, the trail is gone", () => {
    const { rerender } = render(<MailboxStep {...stepProps(true)} />);
    expect(document.querySelector(".way-said-trail")).not.toBeNull();
    rerender(<MailboxStep {...stepProps(false)} />);
    expect(document.querySelector(".way-said-trail")).toBeNull();
  });
});

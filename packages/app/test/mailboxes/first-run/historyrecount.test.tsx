/** @vitest-environment jsdom */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import { TextProvider } from "../../../src/text/index.js";
import mailboxes from "../../../messages/mailboxes.en.json" with { type: "json" };
import { Window } from "../../../src/mailboxes/first-run/Window.js";

const settle = (): Promise<void> => act(async () => {});

function view(historyCount: (win: string) => Promise<number | null>) {
  const run = {
    facts: {},
    cursor: { step: "window", path: ["window"] },
    gated: { state: {} },
    mailbox: null,
    wait: {},
    writes: { problem: null },
    acts: {},
    pull: {},
    about: { historyCount },
    agree: {
      win: "365",
      mailboxCounts: new Map(),
      count: { letters: 3, senders: 2, total: 3, complete: true, mirrored: true },
    },
  };
  const props = { run, say: (key: string) => key } as unknown as ComponentProps<typeof Window>;
  return (
    <TextProvider locale="en" messages={mailboxes as never} timeZone="UTC">
      <Window {...props} />
    </TextProvider>
  );
}

const status = (): string => screen.getByRole("status").textContent ?? "";

afterEach(cleanup);

it("shows the previewed history count beside the message and sender counts", async () => {
  render(view(vi.fn(async () => 12)));
  await settle();
  expect(status()).toContain("12onboarding.countHistory");
});

it("clears a stale history count when the reread fails, and shows a later one", async () => {
  const { rerender } = render(view(vi.fn(async () => 12)));
  await settle();
  expect(status()).toContain("12onboarding.countHistory");
  rerender(
    view(
      vi.fn(async () => {
        throw new Error("offline");
      }),
    ),
  );
  await settle();
  expect(status()).toContain("—onboarding.countHistory");
  expect(status()).toContain("3onboarding.countMessages");
  expect(status()).toContain("2onboarding.countSenders");
  rerender(view(vi.fn(async () => 27)));
  await settle();
  expect(status()).toContain("27onboarding.countHistory");
});

/** @vitest-environment jsdom */
/**
 * THE ONE COMPOSER STANDS OVER THE SHARED TEST ENGINE. The mail ground mounts the composer above every
 * place, so every place's tests that stand the ground stand it over `fakeMail`. When the composer began
 * to read engine members at mount that the shared engine lacked, those other places' tests failed while
 * the writing tests stayed green. Here the ground stands over `fakeMail` alone and Write opens a letter:
 * a member the composer reads that the shared engine lacks fails here, beside the change that reads it.
 */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Frame } from "../../src/frame/Frame.js";
import { NONE } from "../../src/host/index.js";
import { MailGround, mailPlaces } from "../../src/mail/index.js";
import { TextProvider } from "../../src/text/index.js";
import { fakeMail, WORDS } from "../reader/support/mail.js";
import { fakeHost } from "../support/fake-host.js";
import { fakeAddress, fakeWindow } from "../support/fake-window.js";

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const settle = async (): Promise<void> => {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
};

it.each(["desktop", "phone"] as const)("opens Write over the shared test engine (%s)", async (room) => {
  const errors: unknown[] = [];
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    errors.push(args[0]);
  });
  const mail = fakeMail([]);
  const { host } = fakeHost({
    engine: mail.engine,
    service: "self",
    scope: "acct-1",
    mailboxes: NONE,
    places: mailPlaces(),
    above: MailGround,
    window: fakeWindow(room),
    address: fakeAddress("#/compose"),
  });
  render(
    <TextProvider locale="en" messages={WORDS.en} timeZone="Europe/Zurich">
      <Frame host={host} />
    </TextProvider>,
  );
  await settle();
  expect(
    (await screen.findAllByRole("region", { name: WORDS.en.write?.letter as string })).length,
  ).toBeGreaterThan(0);
  expect(
    errors.map(String).filter((e) => /is not a function|Cannot read properties of undefined/.test(e)),
  ).toEqual([]);
});

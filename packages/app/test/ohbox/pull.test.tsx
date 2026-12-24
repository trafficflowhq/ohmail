/** @vitest-environment jsdom */
/**
 * PULL NEW MAIL AT THE OHBOX (the switch's point 66): the mail ground's one binding is handed to the
 * Ohbox, so "Ohbox actions" offers Pull new mail where the engine can pull (and the list under a finger takes the
 * same pull), as today's shell handed its one binding to the view. One binding: a press while a pull is out rings
 * nothing a second time. Where nothing can pull, nothing offers it.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { OhmailEngine } from "@ohmail/client-engine";
import { Frame } from "../../src/frame/Frame.js";
import { NONE } from "../../src/host/index.js";
import { MailGround, mailPlaces, mailReader } from "../../src/mail/index.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import frameEn from "../../messages/frame.en.json" with { type: "json" };
import ohboxEn from "../../messages/ohbox.en.json" with { type: "json" };
import tagsEn from "../../messages/tags.en.json" with { type: "json" };
import { bodyDouble, fakeMail, letter, WORDS } from "../reader/support/mail.js";
import { fakeHost } from "../support/fake-host.js";
import { fakeAddress, fakeWindow } from "../support/fake-window.js";
import { pullDown } from "../touch/touch-world.js";
import mailboxesEn from "../../messages/mailboxes.en.json" with { type: "json" };
import { chromium, pageOf } from "../support/browser-page.js";

const READER = mailReader({ body: bodyDouble().body, look: NONE });
const MESSAGES = {
  ...WORDS.en,
  ...tagsEn,
  mailboxes: mailboxesEn.mailboxes,
  cursor: frameEn.cursor,
  sync: frameEn.sync,
} as Messages;
const O = ohboxEn.ohbox.list;

let rings = 0;
/** An answer to the pull the test holds open: one flight at a time. */
let answer: (() => void) | null = null;
function seat(canPull: boolean, window = fakeWindow("phone"), issue = false) {
  const mail = fakeMail([letter("a")]);
  Object.assign(mail.engine, {
    pullAvailable: () => canPull,
    requestPull: () => {
      rings += 1;
      return new Promise<{ mailboxes: string[] }>((done) => {
        answer = () => done({ mailboxes: [] });
      });
    },
    syncOnce: async () => undefined,
  });
  const { host } = fakeHost({
    engine: mail.engine as OhmailEngine,
    service: "self",
    scope: "acct-1",
    places: mailPlaces(),
    above: MailGround,
    reader: READER,
    window,
    mailboxes: issue
      ? async () => [
          {
            id: "work",
            address: "work",
            displayName: "Work",
            status: "error",
            errorCode: "connect",
            disabledReason: null,
            syncBlockedReason: null,
            syncBlockedSince: null,
            lastSyncAt: null,
            createdAt: "2026-11-02T00:00:00.000Z",
            organizerRole: "organizer",
            organizedBy: null,
            organizerChecked: true,
            organizeConsentedAt: "2026-11-02T00:00:00.000Z",
            initialImportCompletedAt: "2026-11-02T00:00:00.000Z",
          },
        ]
      : NONE,
    address: fakeAddress("#/ohbox"),
  });
  render(
    <TextProvider locale="en" messages={MESSAGES} timeZone="Europe/Zurich">
      <Frame host={host} />
    </TextProvider>,
  );
}
const openMenu = () => fireEvent.click(screen.getByRole("button", { name: O.menu }));
const pullItem = () => screen.queryByRole("menuitem", { name: new RegExp(O.pull) });

beforeEach(() => {
  rings = 0;
  answer = null;
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
});
afterEach(cleanup);

describe("Pull new mail at the Ohbox, over the ground's one binding", () => {
  it("Ohbox actions offers it; a press rings once, and a press while that pull is out rings nothing more", async () => {
    seat(true);
    openMenu();
    expect(pullItem(), "the menu offers Pull new mail").not.toBeNull();
    fireEvent.click(pullItem()!);
    expect(rings).toBe(1);
    expect(screen.getByRole("button", { name: frameEn.sync.pulling })).toBeTruthy();
    openMenu();
    const checking = screen.getByRole("menuitem", { name: frameEn.sync.pulling });
    expect((checking as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(checking);
    if (pullItem() && !(pullItem() as HTMLButtonElement).disabled) fireEvent.click(pullItem()!);
    expect(rings, "a second flight while one is out").toBe(1);
    await act(async () => {
      answer?.();
      await Promise.resolve();
    });
  });

  it("offers nothing where nothing can pull", () => {
    seat(false);
    openMenu();
    expect(pullItem()).toBeNull();
    expect(screen.queryByRole("menuitem", { name: frameEn.sync.activity })).toBeNull();
  });
});

it.each([719, 800, 820, 1280])(
  "keeps tablet sync activity in Ohbox actions without a separate row above search at %i",
  (width) => {
    const tablet = fakeWindow("fold");
    tablet.resize(width, width > 1000 ? 800 : 1180);
    seat(true, tablet);
    expect.soft(screen.queryByRole("button", { name: frameEn.sync.activity }) === null).toBe(true);
    openMenu();
    expect(pullItem()).not.toBeNull();
    expect(screen.queryByRole("menuitem", { name: frameEn.sync.activity }) !== null).toBe(true);
    fireEvent.click(screen.getByRole("menuitem", { name: frameEn.sync.activity }));
    expect(screen.getByRole("dialog", { name: frameEn.sync.activity }).hasAttribute("data-sheet")).toBe(true);
    expect(rings).toBe(0);
  },
);

it("preserves the fold header activity markup for a fine pointer", async () => {
  const laptop = fakeWindow("fold");
  laptop.resize(820, 1180, "fine");
  seat(true, laptop);
  const button = screen.getByRole("button", { name: "Sync activity" });
  const header = button.closest(".oh-sync-phone")!;
  const { createHash } = await import("node:crypto");
  const stable = header.outerHTML.replace(/«r[0-9a-z]+»/g, "id").replace(/_r_[a-z0-9]+_/g, "id");
  expect(createHash("sha256").update(stable).digest("hex")).toBe(
    "1239efa1922565fbf5629ee59224cb72c1a611347724ac7d70e99beba1667728",
  );
  fireEvent.click(button);
  expect(screen.getByRole("dialog", { name: "Sync activity" }).hasAttribute("data-sheet")).toBe(false);
  expect(rings).toBe(0);
});

function openActivity() {
  openMenu();
  fireEvent.click(screen.getByRole("menuitem", { name: frameEn.sync.activity }));
}

it("keeps phone search directly under the title during a pull", async () => {
  seat(true);
  const list = document.querySelector(".ob-scroll")!;
  expect(document.querySelector(".oh-sync-phone")).toBeNull();
  pullDown(list.querySelector(".oh-sheet")!, 160);
  expect(rings).toBe(1);
  expect(document.querySelector(".tc-pull[data-held]")).toBeTruthy();
  expect(document.querySelector(".oh-sync-phone")).toBeNull();
  openActivity();
  fireEvent.click(screen.getByRole("menuitem", { name: "Collapse" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: O.menu }));
  await act(async () => answer?.());
});

it("marks a broken mailbox beside Ohbox actions even with activity closed", async () => {
  seat(true, fakeWindow("phone"), true);
  const mark = await screen.findByRole("img", { name: frameEn.sync.syncIssue });
  expect(mark.closest(".oh-listhead-aside")).toBeTruthy();
  openActivity();
  expect(screen.getByText("work")).toBeTruthy();
  expect(screen.getByText(mailboxesEn.mailboxes.tryAgain)).toBeTruthy();
  fireEvent.click(screen.getByRole("menuitem", { name: "Collapse" }));
  expect(mark.isConnected).toBe(true);
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 360, height: 844 } });
    await page.setContent(
      pageOf(
        { root: 'data-device="phone" data-touch="1"', html: document.querySelector(".ob-list")!.outerHTML },
        "",
        ["packages/app/src/ohbox/ohbox.css"],
      ),
    );
    const dot = await page.locator(".ob-actions .oh-sync-problem").boundingBox();
    const button = await page.getByRole("button", { name: O.menu }).boundingBox();
    expect(dot!.width).toBeGreaterThan(0);
    expect(dot!.x).toBeGreaterThan(button!.x + button!.width / 2);
    expect(dot!.x + dot!.width).toBeLessThanOrEqual(button!.x + button!.width);
    expect(dot!.y).toBeGreaterThanOrEqual(button!.y);
    expect(dot!.y + dot!.height).toBeLessThan(button!.y + button!.height / 2);
  } finally {
    await browser.close();
  }
});

it("the phone menu opens a sheet and leaves the pull to its action", async () => {
  seat(true);
  openActivity();
  const dialog = screen.getByRole("dialog", { name: "Sync activity" });
  expect(dialog.hasAttribute("data-sheet")).toBe(true);
  expect(rings).toBe(0);
  fireEvent.click(pullItem()!);
  expect(rings).toBe(1);
  expect(screen.queryByRole("dialog")).toBeNull();
  await act(async () => answer?.());
});

it("anchors the header card and shows p at a laptop width with a fine pointer", () => {
  const laptop = fakeWindow("desktop");
  laptop.resize(1024);
  seat(true, laptop);
  const trigger = screen.getByRole("button", { name: "Sync activity" });
  fireEvent.click(trigger);
  const dialog = screen.getByRole("dialog", { name: "Sync activity" });
  expect(dialog.hasAttribute("data-sheet")).toBe(false);
  expect(pullItem()?.querySelector(".oh-key")?.textContent).toBe("p");
  fireEvent.keyDown(pullItem()!, { key: "Escape" });
  expect(document.activeElement).toBe(trigger);
});

it.each([390, 360, 412])("gives search a full field and a gap above the list at %i", async (width) => {
  seat(true);
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width, height: 844 } });
    await page.setContent(
      pageOf(
        { root: 'data-device="phone" data-touch="1"', html: document.querySelector(".ob-list")!.outerHTML },
        "",
        ["packages/app/src/place-list/quick-find.css", "packages/app/src/ohbox/ohbox.css"],
      ),
    );
    const field = await page.locator(".oh-findfield").boundingBox();
    const card = await page.locator(".ob-scroll .oh-sheet").first().boundingBox();
    const full = await page.evaluate(() =>
      parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--h-l")),
    );
    expect(field!.height).toBeGreaterThanOrEqual(full);
    expect(field!.width).toBeGreaterThanOrEqual(width - 48);
    expect(card!.y - field!.y - field!.height).toBeGreaterThanOrEqual(12);
  } finally {
    await browser.close();
  }
});

it("preserves the desktop Ohbox header markup", async () => {
  seat(true, fakeWindow("desktop"));
  const header = screen.getByRole("heading", { level: 1, name: "Ohbox" }).closest(".oh-listhead")!;
  const { createHash } = await import("node:crypto");
  const stable = header.outerHTML.replace(/«r[0-9a-z]+»/g, "id").replace(/_r_[a-z0-9]+_/g, "id");
  expect(createHash("sha256").update(stable).digest("hex")).toBe(
    "c786764f0e33c48bab185003425c3d37c2bf532e0327f6a9e0aed54c0d6cac69",
  );
});

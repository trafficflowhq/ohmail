/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MailboxRow } from "@ohmail/app-logic/mailboxes/pane/types";
import { saidOfReturn } from "@ohmail/app-logic/mailboxes/connect/refusal";
import {
  GOOGLE_FAILURES,
  SIGN_IN_FAILURES,
  type SignInWays,
} from "@ohmail/app-logic/mailboxes/connect/types";
import mailboxesDe from "../../../messages/mailboxes.de.json" with { type: "json" };
import { fakeDoor, later, no, P, REFUSED_PASSWORD, refusal, type DoorScript } from "../connect/support.js";
import { A, B, M, NOW, WINDOW_CLOSED, drawPane, factorButtons, fakePane, id, ok, row } from "./support.js";

/**
 * A REFUSED MAILBOX IS SIGNED IN AGAIN IN AS FEW STEPS AS CAN BE. The mail's button, the app's notice and the way
 * back from a provider all lead to one address, the row by its id: it stands open with its form, which asks for the
 * new password alone. The next refused mailbox follows by itself, and Cancel ends it.
 */
const settle = (): Promise<void> => act(async () => {});
const rowButton = (address: string) =>
  screen.getByRole("button", { name: new RegExp(address.replace(/\./g, "\\.")) });
const isOpen = (address: string) => rowButton(address).getAttribute("aria-expanded") === "true";
const password = () => screen.getByLabelText<HTMLInputElement>(M.signInAgainPassword_gmail);
const press = async (name: string) => {
  fireEvent.click(screen.getByRole("button", { name }));
  await settle();
};
const typeAndSend = async (secret: string) => {
  fireEvent.change(password(), { target: { value: secret } });
  await press(M.signInAgainConfirm);
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const DAY_AGO = new Date(NOW - 24 * 60 * 60_000).toISOString();
const refused = (raw: string, address: string, over: Partial<MailboxRow> = {}) =>
  row(raw, address, { provider: "gmail", status: "error", errorCode: "auth", lastSyncAt: DAY_AGO, ...over });
const mended = (raw: string, address: string, over: Partial<MailboxRow> = {}) =>
  row(raw, address, { provider: "gmail", lastSyncAt: DAY_AGO, ...over });
const ALLOWED = ok({ emailVerified: true, access: null });
const GOOGLE = (gate: "open" | "paid_plan" | "admin_required" | "full" = "open"): SignInWays => ({
  microsoft: { redirect: false, device: false },
  google: { redirect: true, device: false, gate },
});

async function pane(
  lists: readonly (readonly MailboxRow[])[],
  script: DoorScript = {},
  over: Parameters<typeof drawPane>[1] = {},
) {
  const wire = fakePane({
    list: lists.map((rows) => ok(rows)),
    allowance: Array.from({ length: 9 }, () => ALLOWED),
  });
  const door = fakeDoor(script);
  const view = drawPane(wire.wire, { connect: door.door, ...over });
  await settle();
  return { wire, door, view };
}

describe("the address of a refused mailbox", () => {
  it("opens its row with the form, which asks for one thing and links the provider's own page beside it", async () => {
    const { wire } = await pane([[row("mbx-a", A), refused("mbx-b", B)]], {}, { opened: "mbx-b" });
    expect([isOpen(A), isOpen(B)]).toEqual([false, true]);
    expect(
      screen.getAllByRole("textbox", { hidden: false }).filter((f) => f.closest("details") === null),
    ).toEqual([]);
    expect(password().type).toBe("password");
    expect(document.activeElement).toBe(password());
    const page = screen.getByRole("link", { name: new RegExp(P.help_gmail) });
    expect(page.getAttribute("href")).toBe("https://myaccount.google.com/apppasswords");
    expect(page.getAttribute("target")).toBe("_blank");
    expect(screen.getByRole("link", { name: new RegExp(P.prereq_gmail) })).toBeTruthy();
    expect(wire.writes(), "the address wrote something").toEqual([]);
  });

  it("the form stands right under the reason, before the row's details and its Remove", async () => {
    await pane([[refused("mbx-b", B)]], {}, { opened: "mbx-b" });
    const before = (a: Element, b: Element) =>
      Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    const [reason, form] = [document.querySelector(".mbx-status")!, password().closest("form")!];
    expect(before(reason, form)).toBe(true);
    expect(before(form, screen.getByText(M.details))).toBe(true);
    expect(before(form, screen.getByRole("button", { name: M.remove }))).toBe(true);
    expect(
      screen.queryByRole("button", { name: M.syncNow }),
      "a sync answers no refused password",
    ).toBeNull();
  });

  it("servers and user name stay reachable, folded", async () => {
    await pane([[refused("mbx-b", B)]], {}, { opened: "mbx-b" });
    const fold = screen.getByLabelText(M.imapLabel).closest("details")!;
    expect(fold.open).toBe(false);
    expect(within(fold).getByText(M.serverSettingsAction)).toBeTruthy();
    for (const label of [M.imapLabel, M.smtpLabel, M.imapUserLabel])
      expect(within(fold).getByLabelText(label)).toBeTruthy();
  });

  it("a provider that takes no app password is asked for the password, with no link to a page of app passwords", async () => {
    await pane([[refused("mbx-b", B, { provider: "imap" })]], {}, { opened: "mbx-b" });
    expect(screen.getByLabelText(M.signInAgainPassword)).toBeTruthy();
    expect(screen.queryAllByRole("link")).toEqual([]);
  });

  it("a healthy mailbox opens without a form, and so does one refused for another reason", async () => {
    await pane(
      [[mended("mbx-a", A), row("mbx-b", B, { status: "error", errorCode: "connect" })]],
      {},
      { opened: "mbx-a" },
    );
    expect(screen.queryByLabelText(M.passwordLabel)).toBeNull();
    cleanup();
    await pane([[row("mbx-b", B, { status: "error", errorCode: "connect" })]], {}, { opened: "mbx-b" });
    expect(screen.queryByLabelText(M.passwordLabel)).toBeNull();
    expect(screen.queryByLabelText(M.signInAgainPassword)).toBeNull();
  });

  it("the form left with Cancel stays shut while the list is read again; the row's own press opens it", async () => {
    const rows = [refused("mbx-b", B)];
    const { door } = await pane([rows, rows, rows, rows], {}, { opened: "mbx-b" });
    await press(M.cancel);
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(screen.queryByLabelText(M.signInAgainPassword_gmail)).toBeNull();
    expect(door.of("edit")).toEqual([]);
    await press(M.signInAgainAction);
    expect(password()).toBeTruthy();
  });

  it("what was typed is kept while the person is at the provider's page and the list is read again", async () => {
    const rows = [refused("mbx-b", B)];
    await pane([rows, rows, rows, rows], {}, { opened: "mbx-b" });
    fireEvent.change(password(), { target: { value: "half of it" } });
    fireEvent.click(screen.getByRole("link", { name: new RegExp(P.help_gmail) }));
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(password().value).toBe("half of it");
  });

  it("a mailbox mended from another tab leaves the form where it stands, with what was typed", async () => {
    const ground = (roster: MailboxRow[]) => ({ roster, importing: false, refresh: vi.fn(), sync: vi.fn() });
    const { view } = await pane([], {}, { opened: "mbx-b", ground: ground([refused("mbx-b", B)]) });
    fireEvent.change(password(), { target: { value: "half of it" } });
    const field = password();
    view.redraw({ ground: ground([mended("mbx-b", B)]) });
    await settle();
    expect(document.querySelector(".mbx-status")!.textContent).toContain(M.upToDate);
    expect(password()).toBe(field);
    expect(field.value).toBe("half of it");
  });
});

describe("the new password", () => {
  /** What the person types here, and what its edit sends for the one mailbox. */
  const typed = "abcd efgh";
  const sent = { mailboxId: "mbx-b", patch: { imap: { pass: typed } } };

  it("is sent once for both presses of a double click, and the row waits for the first sync before it says up to date", async () => {
    const answer = later<ReturnType<typeof ok<null>>>();
    const synced = mended("mbx-b", B, { lastSyncAt: new Date(NOW).toISOString() });
    const { door, view } = await pane(
      [[refused("mbx-b", B)], [mended("mbx-b", B)], [synced], [synced], [synced]],
      { edit: [answer.promise] },
      { opened: "mbx-b" },
    );
    fireEvent.change(password(), { target: { value: typed } });
    const form = password().closest("form")!;
    fireEvent.submit(form);
    fireEvent.submit(form);
    await settle();
    expect(door.of("edit").map((c) => c.sent)).toEqual([sent]);
    await act(async () => answer.resolve(ok(null)));
    await settle();
    expect(screen.getByText(M.oauthReconnected.replace("{address}", B))).toBeTruthy();
    expect(screen.queryByLabelText(M.signInAgainPassword_gmail)).toBeNull();
    expect(view.drained).toEqual(["refresh", "sync"]);
    const status = () => document.querySelector(".mbx-status")!.textContent!;
    expect(status(), "a password alone is no sync").toContain(M.syncRunning);
    expect(status()).not.toContain(M.upToDate);
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(status()).toContain(M.upToDate);
  });

  it("refused twice says so at the form each time, keeps what was typed, and nothing else opens", async () => {
    const { door } = await pane(
      [[refused("mbx-a", A), refused("mbx-b", B)]],
      { edit: [REFUSED_PASSWORD, REFUSED_PASSWORD] },
      { opened: "mbx-b" },
    );
    for (const secret of ["first wrong", "second wrong"]) {
      await typeAndSend(secret);
      expect(screen.getByRole("alert").closest("form")).toBe(password().closest("form"));
      expect(password().value).toBe(secret);
    }
    expect(door.of("edit")).toHaveLength(2);
    expect([isOpen(A), isOpen(B)]).toEqual([false, true]);
  });

  it("an expired second factor is asked for at the form, and the password is sent once more after it, by itself", async () => {
    const { door } = await pane(
      [[refused("mbx-b", B)], [mended("mbx-b", B)]],
      { edit: [WINDOW_CLOSED, ok(null)] },
      { opened: "mbx-b", factor: factorButtons({ asks: [] }) },
    );
    await typeAndSend(typed);
    expect(door.of("edit"), "nothing is sent again before the factor").toHaveLength(1);
    await press("verify");
    expect(door.of("edit").map((c) => c.sent)).toEqual([sent, sent]);
    expect(screen.getByText(M.oauthReconnected.replace("{address}", B))).toBeTruthy();
  });

  it("a refusal about the server opens the folded fields", async () => {
    const down = no(refusal("mailbox_probe_failed", { reason: "connect", transport: "smtp" }));
    await pane([[refused("mbx-b", B)]], { edit: [down] }, { opened: "mbx-b" });
    await typeAndSend("abcd");
    expect(screen.getByLabelText(M.smtpLabel).closest("details")!.open).toBe(true);
  });

  it("a mailbox signed in meanwhile in another tab says what the server says, and stays as it is", async () => {
    const taken = no(refusal("mailbox_signs_in_with_oauth", { provider: "google" }, 409));
    await pane([[refused("mbx-b", B)]], { edit: [taken] }, { opened: "mbx-b" });
    await typeAndSend("abcd");
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(password()).toBeTruthy();
  });
});

describe("several refused mailboxes", () => {
  const C = "team@lichtgrat.example";

  it("the next one follows by itself, then none is left; the finished row steps back", async () => {
    const { door } = await pane(
      [
        [refused("mbx-a", A), refused("mbx-b", B), row("mbx-c", C)],
        // The first read after each write lags behind it: a mended mailbox is never asked for again.
        [refused("mbx-a", A), refused("mbx-b", B), row("mbx-c", C)],
        [mended("mbx-a", A), mended("mbx-b", B), row("mbx-c", C)],
      ],
      { edit: [ok(null), ok(null)] },
      { opened: "mbx-b" },
    );
    await typeAndSend("for the second");
    expect([isOpen(A), isOpen(B)]).toEqual([true, false]);
    expect(password().value, "one mailbox's password stood in another's form").toBe("");
    expect(document.activeElement).toBe(password());
    const said = (address: string) => screen.getByText(M.oauthReconnected.replace("{address}", address));
    expect(screen.getByRole("group", { name: A }).contains(said(B)), "said where the person now is").toBe(
      true,
    );
    await typeAndSend("for the first");
    expect(said(A).closest('[data-mailbox=""]')).toBeNull();
    expect(door.of("edit").map((c) => (c.sent as { mailboxId: string }).mailboxId)).toEqual([
      "mbx-b",
      "mbx-a",
    ]);
    expect(screen.queryByLabelText(M.signInAgainPassword_gmail)).toBeNull();
    expect(isOpen(C)).toBe(false);
  });

  it("an edit without a new password says nothing is connected again, and no other form opens", async () => {
    const { door } = await pane(
      [[refused("mbx-a", A), refused("mbx-b", B)]],
      { edit: [ok(null)] },
      { opened: "mbx-a" },
    );
    fireEvent.change(screen.getByLabelText(M.senderNameLabel), { target: { value: "Anna at work" } });
    await press(M.signInAgainConfirm);
    expect(door.of("edit").map((c) => c.sent)).toEqual([
      { mailboxId: "mbx-a", patch: { displayName: "Anna at work" } },
    ]);
    expect(screen.queryByText(M.oauthReconnected.replace("{address}", A))).toBeNull();
    expect(isOpen(B)).toBe(false);
    expect(screen.queryByLabelText(M.signInAgainPassword_gmail)).toBeNull();
    // It still asks: the row's own press opens the form again.
    expect(screen.getAllByRole("button", { name: M.signInAgainAction }).length).toBeGreaterThan(0);
  });

  it("Cancel stops: no other form opens", async () => {
    await pane([[refused("mbx-a", A), refused("mbx-b", B)]], {}, { opened: "mbx-b" });
    await press(M.cancel);
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(screen.queryByLabelText(M.signInAgainPassword_gmail)).toBeNull();
    expect(isOpen(A)).toBe(false);
  });

  it("an ordinary edit is followed by nothing", async () => {
    await pane(
      [
        [row("mbx-a", A), refused("mbx-b", B)],
        [row("mbx-a", A), refused("mbx-b", B)],
      ],
      { edit: [ok(null)] },
      { opened: "mbx-a" },
    );
    await press(M.edit);
    fireEvent.change(screen.getByLabelText(M.passwordLabel), { target: { value: "another" } });
    await press(M.continue);
    expect(isOpen(B)).toBe(false);
  });
});

describe("Sign in with Google as the second way", () => {
  const google = () => screen.queryByRole("button", { name: M.googleContinue });

  it("starts the provider's sign-in for this very mailbox, and stands in its ordinary edit too", async () => {
    const { door } = await pane(
      [[refused("mbx-b", B)]],
      { ways: GOOGLE(), start: [ok("leaving")] },
      { opened: "mbx-b" },
    );
    fireEvent.click(google()!);
    fireEvent.click(google()!);
    await settle();
    expect(door.of("start").map((c) => c.sent)).toEqual([
      { provider: "google", purpose: "edit", mailboxId: "mbx-b" },
    ]);
    expect(door.of("edit")).toEqual([]);
    cleanup();
    await pane([[mended("mbx-b", B)]], { ways: GOOGLE() }, { opened: "mbx-b" });
    await press(M.edit);
    expect(google()).not.toBeNull();
  });

  it.each([
    [
      "no seat left",
      refusal("unavailable", { reason: "google_seats_full" }),
      "googleReturn_google_seats_full",
    ],
    [
      "a plan without it",
      refusal("payment_required", { reason: "paid_plan_required" }),
      "googleReturn_paid_plan_required",
    ],
    ["a server without it", refusal("oauth_unconfigured"), "googleReturn_oauth_unconfigured"],
    ["a mailbox removed meanwhile", refusal("not_found"), "googleReturn_mailbox_gone"],
  ] as const)(
    "a start refused for %s is said in the catalogue's words, at the form, as a finish would be",
    async (_, why, key) => {
      const { door } = await pane(
        [[refused("mbx-b", B)]],
        { ways: GOOGLE(), start: [no(why)] },
        { opened: "mbx-b" },
      );
      fireEvent.click(google()!);
      await settle();
      expect(door.of("start")).toHaveLength(1);
      const said = screen.getByText(M[key]);
      expect(said.closest('[role="alert"]')).not.toBeNull();
      expect(said.closest("form")).toBe(password().closest("form"));
      expect(document.body.textContent).not.toContain(why.message);
    },
  );

  it.each([
    ["the server runs none", { microsoft: { redirect: false, device: false } }, {}],
    ["the plan has none", GOOGLE("paid_plan"), {}],
    ["the administrator has not set it up", GOOGLE("admin_required"), {}],
    ["no seat is left", GOOGLE("full"), {}],
    ["the mailbox is elsewhere", GOOGLE(), { provider: "imap" }],
  ] as const)("is not offered where %s", async (_, ways, over) => {
    await pane([[refused("mbx-b", B, over)]], { ways }, { opened: "mbx-b" });
    expect(screen.getByRole("button", { name: M.signInAgainConfirm })).toBeTruthy();
    expect(google()).toBeNull();
  });

  it.each([
    [
      "a declined consent",
      { kind: "refused", reason: "consent_declined" },
      M.oauth_google_consent_declined,
      "status",
    ],
    [
      "an administrator who has to allow it",
      { kind: "refused", reason: "admin_consent_required" },
      M.oauth_google_admin_consent_required,
      "alert",
    ],
    [
      "another address",
      { kind: "failed", reason: "address_mismatch", message: "Not in this language." },
      M.googleReturn_address_mismatch,
      "alert",
    ],
    [
      "a page that was lost",
      { kind: "failed", reason: null, message: "The server's own sentence." },
      "The server's own sentence.",
      "alert",
    ],
  ] as const)(
    "%s comes back to the same form, once, with the mailbox as it was",
    async (_, back, sentence, role) => {
      const { wire } = await pane(
        [[refused("mbx-a", A), refused("mbx-b", B)]],
        { ways: GOOGLE(), returned: { ...back, provider: "google", mailbox: id("mbx-b") } },
        { opened: "mbx-b" },
      );
      const said = screen.getByText(sentence);
      expect(document.body.textContent, "Google's answer spoke of Microsoft").not.toMatch(/Microsoft/);
      expect(said.closest("form")).toBe(password().closest("form"));
      expect(said.closest(`[role="${role}"]`)).not.toBeNull();
      expect(screen.getAllByText(sentence)).toHaveLength(1);
      expect([isOpen(A), isOpen(B)]).toEqual([false, true]);
      expect(wire.writes()).toEqual([]);
      // Said once: the form opened again by hand starts afresh.
      await press(M.cancel);
      await press(M.signInAgainAction);
      expect(screen.queryByText(sentence)).toBeNull();
    },
  );

  it.each([
    ["cancelled", { kind: "refused", reason: "consent_declined" }, "oauth_google_consent_declined"],
    [
      "refused by the server",
      { kind: "failed", reason: "mailbox_gone", message: "" },
      "googleReturn_mailbox_gone",
    ],
  ] as const)(
    "a sign-in %s for a mailbox disconnected meanwhile is said above the rows, not lost",
    async (_, back, key) => {
      await pane(
        [[refused("mbx-a", A), refused("mbx-b", B, { status: "disabled", errorCode: null })]],
        { ways: GOOGLE(), returned: { ...back, provider: "google", mailbox: id("mbx-b") } },
        { opened: "mbx-b" },
      );
      expect(screen.getAllByText(M[key])).toHaveLength(1);
      expect(screen.getByText(M[key]).closest("form")).toBeNull();
    },
  );

  it("every way Google's finish can fail has its own sentence, in both languages, and one that is unknown has a plain one", () => {
    const german = (mailboxesDe as { mailboxes: Record<string, string> }).mailboxes;
    for (const reason of [...SIGN_IN_FAILURES, ...GOOGLE_FAILURES]) {
      const { said } = saidOfReturn(
        { kind: "failed", reason, message: "English from the server.", provider: "google" },
        "edit",
      );
      expect(said).toEqual({ ns: "mailboxes", key: `googleReturn_${reason}` });
      const key = `googleReturn_${reason}`;
      expect((M as Record<string, string>)[key], reason).toMatch(/\.$/);
      expect(german[key], reason).toMatch(/\.$/);
      expect(german[key], reason).not.toBe((M as Record<string, string>)[key]);
    }
    expect(
      saidOfReturn({ kind: "failed", reason: null, message: "", provider: "google" }, "edit").said,
    ).toEqual({ ns: "mailboxes", key: "oauth_google_consent_failed" });
  });

  it("a declined consent for a mailbox that works brings its edit back too", async () => {
    await pane(
      [[mended("mbx-b", B)]],
      {
        ways: GOOGLE(),
        returned: { kind: "refused", reason: "consent_declined", provider: "google", mailbox: id("mbx-b") },
      },
      { opened: "mbx-b" },
    );
    expect(screen.getByLabelText(M.passwordLabel)).toBeTruthy();
    expect(screen.getByText(M.oauth_google_consent_declined)).toBeTruthy();
  });

  it("connected: said, and the next refused mailbox follows", async () => {
    const signedIn = mended("mbx-b", B, { authKind: "oauth" });
    await pane(
      [
        [refused("mbx-a", A), refused("mbx-b", B)],
        [refused("mbx-a", A), signedIn],
      ],
      {
        ways: GOOGLE(),
        returned: { kind: "connected", created: false, address: B, provider: "google", mailbox: id("mbx-b") },
      },
      { opened: "mbx-b" },
    );
    await settle();
    expect(screen.getByText(M.oauthReconnected.replace("{address}", B))).toBeTruthy();
    expect([isOpen(A), isOpen(B)]).toEqual([true, false]);
    expect(password()).toBeTruthy();
  });
});

/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mailboxErrorKey } from "@ohmail/app-logic/mail-state/mailbox-error-key";
import { rowStateOf, signsInWithAppPassword } from "@ohmail/app-logic/mailboxes/pane/said";
import { saidOfReturn } from "@ohmail/app-logic/mailboxes/connect/refusal";
import { J, M, O, P, draw, fakeDoor, id, no, refusal } from "./support.js";

/**
 * GMAIL'S TWO WAYS IN: the App Password first, recommended, for everyone; "Sign in with Google" below it where the
 * server runs it, open, for paid plans only (shown, unavailable, with the way to upgrade), or hidden once every seat
 * is used. And what a Gmail mailbox signed in with Google says when Google ends the
 * sign-in: sign in again, never "the password was refused".
 */
afterEach(cleanup);

const press = (name: string): void => void fireEvent.click(screen.getByRole("button", { name }));
const settle = (): Promise<void> => act(async () => {});
const GMAIL = "Gmail";
const BOTH = {
  microsoft: { redirect: false, device: false },
  google: { redirect: true, device: false },
} as const;

describe("the Gmail tile", () => {
  const ways = (gate?: "open" | "paid_plan" | "admin_required" | "full") => ({
    microsoft: { redirect: false, device: false },
    google: { redirect: true, device: false, ...(gate ? { gate } : {}) },
  });

  it.each(["firstRun", "add"] as const)("shows one short App Password instruction in %s", async (kind) => {
    const { door } = fakeDoor({ ways: ways("open") });
    draw(door, { purpose: { kind } });
    await settle();
    press(GMAIL);
    expect(screen.getByRole("button", { name: GMAIL, pressed: true })).toBeTruthy();
    expect(screen.getByText(P.need_gmail)).toBeTruthy();
    expect(P.need_gmail).toMatch(/^[^.!?]{1,110}\.$/);
    expect(screen.queryByText(P.needLabel)).toBeNull();
    expect(screen.queryByText(O.passwordHint)).toBeNull();
    expect(screen.queryByText(M.googleAppPasswordChoiceNote)).toBeNull();
  });

  it("offers two labelled ways, keeps App Password selected, and starts Google's flow from its choice", async () => {
    const { door, of } = fakeDoor({ ways: ways("open"), start: [{ ok: true, value: "leaving" }] });
    draw(door, { purpose: { kind: "join" } });
    await settle();
    press(GMAIL);
    const choices = screen.getByRole("radiogroup", { name: M.googleWaysLabel });
    const appPassword = screen.getByLabelText(J.appPasswordLabel);
    expect(choices.compareDocumentPosition(appPassword) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole("radio", { name: new RegExp(`^${M.googleAppPasswordFirst}`) })).toBeTruthy();
    expect(screen.getByText(P.need_gmail)).toBeTruthy();
    expect(screen.getByRole("link", { name: new RegExp(P.prereq_gmail) })).toBeTruthy();
    expect(screen.getByRole("link", { name: new RegExp(P.help_gmail) })).toBeTruthy();
    expect(P.need_gmail.length).toBeLessThan(180);
    const edge = screen.getByText(P.note_gmail);
    expect(edge.closest("details")?.hasAttribute("open")).toBe(false);
    fireEvent.click(screen.getByText(P.gmailEdgeSummary));
    expect(edge.closest("details")?.hasAttribute("open")).toBe(true);
    expect(screen.getByText(P.note_gmail)).toBeTruthy();
    expect(
      screen.getByRole("radio", { name: new RegExp(`^${M.googleContinue}`) }).getAttribute("aria-checked"),
    ).toBe("false");
    expect(
      screen
        .getByRole("radio", { name: new RegExp(`^${M.googleAppPasswordFirst}`) })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(screen.queryByText(M.googlePaidOnly)).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: new RegExp(`^${M.googleContinue}`) }));
    await settle();
    expect(
      screen.getByRole("radio", { name: new RegExp(`^${M.googleContinue}`) }).getAttribute("aria-checked"),
    ).toBe("true");
    expect(
      screen
        .getByRole("radio", { name: new RegExp(`^${M.googleAppPasswordFirst}`) })
        .getAttribute("aria-checked"),
    ).toBe("false");
    expect(screen.getByRole("button", { name: M.googleContinue })).toBeTruthy();
    expect(screen.queryByLabelText(J.appPasswordLabel)).toBeNull();
    expect(screen.queryByRole("textbox", { name: J.mailboxUser })).toBeNull();
    expect(screen.getByText(M.googleUnverifiedNote)).toBeTruthy();
    expect(screen.getByText(M.googleUnverifiedNote).textContent).toContain(
      "ohmail never sees your Google password.",
    );
    press(M.googleContinue);
    await settle();
    expect(of("start").map((call) => call.sent)).toEqual([{ provider: "google", purpose: "join" }]);
  });

  it("a server that names no gate keeps Google's sign-in open below the App Password", async () => {
    const { door } = fakeDoor({ ways: BOTH });
    draw(door, { purpose: { kind: "join" } });
    await settle();
    press(GMAIL);
    const google = screen.getByRole("radio", {
      name: new RegExp(`^${M.googleContinue}`),
    }) as HTMLButtonElement;
    expect(google.getAttribute("aria-checked")).toBe("false");
    expect(google.disabled).toBe(false);
  });

  it("on a trial it is shown greyed out, with the paid plans, the way to upgrade and the App Password as today's way", async () => {
    const plans = vi.fn();
    const { door, of } = fakeDoor({ ways: ways("paid_plan") });
    draw(door, { purpose: { kind: "add" }, plans });
    await settle();
    press(GMAIL);
    expect(screen.getByLabelText(J.appPasswordLabel)).toBeTruthy();
    const google = screen.getByRole("radio", {
      name: new RegExp(`^${M.googleContinue}`),
    }) as HTMLButtonElement;
    expect(google.disabled).toBe(true);
    fireEvent.click(google);
    await settle();
    expect(of("start")).toEqual([]);
    expect(screen.getByText(M.googlePaidOnly)).toBeTruthy();
    press(M.googleUpgrade);
    expect(plans).toHaveBeenCalledTimes(1);
  });

  it("a mount with no plans page draws no upgrade press", async () => {
    const { door } = fakeDoor({ ways: ways("paid_plan") });
    draw(door, { purpose: { kind: "join" } });
    await settle();
    press(GMAIL);
    expect(screen.getByText(M.googlePaidOnly)).toBeTruthy();
    expect(screen.queryByRole("button", { name: M.googleUpgrade })).toBeNull();
  });

  it("on a capped host without a billing program asks for the administrator", async () => {
    const { door } = fakeDoor({ ways: ways("admin_required") });
    draw(door, { purpose: { kind: "join" }, plans: () => {} });
    await settle();
    press(GMAIL);
    expect(screen.getByText(M.googleAdminRequired)).toBeTruthy();
    expect(screen.queryByText(M.googlePaidOnly)).toBeNull();
    expect(screen.queryByRole("button", { name: M.googleUpgrade })).toBeNull();
  });

  it("when every seat is used it is not offered to a new connection at all", async () => {
    const { door } = fakeDoor({ ways: ways("full") });
    draw(door, { purpose: { kind: "add" }, plans: () => {} });
    await settle();
    press(GMAIL);
    expect(screen.getByLabelText(J.appPasswordLabel)).toBeTruthy();
    expect(screen.queryByRole("radio", { name: M.googleContinue })).toBeNull();
    expect(screen.queryByText(M.googlePaidOnly)).toBeNull();
  });

  it("where the sign-in is not run here, the Gmail tile is the App Password form it always was", async () => {
    const { door } = fakeDoor({ ways: { microsoft: { redirect: false, device: false } } });
    draw(door, { purpose: { kind: "join" } });
    await settle();
    press(GMAIL);
    expect(screen.getByLabelText(J.appPasswordLabel)).toBeTruthy();
    expect(screen.queryByRole("radio", { name: M.googleContinue })).toBeNull();
    expect(screen.queryByText(M.googlePaidOnly)).toBeNull();
  });

  it("an App Password refused on a work or school address says its administrator may allow only Sign in with Google", async () => {
    const refusedHere = no(
      refusal("mailbox_probe_failed", { reason: "auth", transport: "imap", authHint: "workspace_blocked" }),
    );
    const { door } = fakeDoor({ ways: ways("paid_plan"), connect: [refusedHere] });
    draw(door, { purpose: { kind: "join" } });
    await settle();
    press(GMAIL);
    fireEvent.change(screen.getByLabelText(J.mailboxAddress), {
      target: { value: "mila@lichtgrat.example" },
    });
    fireEvent.change(screen.getByLabelText(J.appPasswordLabel), { target: { value: "abcdefghijklmnop" } });
    fireEvent.submit(screen.getByLabelText(J.appPasswordLabel).closest("form")!);
    await settle();
    expect(screen.getByText(M.probe_auth_gmail_workspace_blocked)).toBeTruthy();
  });

  it("signing in again on a mailbox that signs in with Google is never gated", async () => {
    const { door, of } = fakeDoor({ ways: ways("paid_plan"), start: [{ ok: true, value: "leaving" }] });
    draw(door, {
      purpose: {
        kind: "reconnect",
        mailbox: {
          id: id("mbx-g"),
          address: "mila@lichtgrat.example",
          provider: "gmail",
          signsIn: "provider",
        },
      },
    });
    await settle();
    press(M.googleReconnect);
    await settle();
    expect(of("start").map((call) => call.sent)).toEqual([
      { provider: "google", purpose: "reconnect", mailboxId: "mbx-g" },
    ]);
  });

  it("a Gmail mailbox signed in with Google reconnects by signing in again, never by a password", async () => {
    const { door, of } = fakeDoor({ ways: BOTH, start: [{ ok: true, value: "leaving" }] });
    draw(door, {
      purpose: {
        kind: "reconnect",
        mailbox: {
          id: id("mbx-g"),
          address: "mila@lichtgrat.example",
          provider: "gmail",
          signsIn: "provider",
        },
      },
    });
    await settle();
    expect(screen.queryByLabelText(J.appPasswordLabel)).toBeNull();
    press(M.googleReconnect);
    await settle();
    expect(of("start").map((call) => call.sent)).toEqual([
      { provider: "google", purpose: "reconnect", mailboxId: "mbx-g" },
    ]);
  });
});

describe("what a Google sign-in that came back says", () => {
  it("in Google's words, the administrator's block named as such", () => {
    expect(
      saidOfReturn({ kind: "refused", reason: "admin_consent_required", provider: "google" }, "add").said,
    ).toEqual({ ns: "mailboxes", key: "oauth_google_admin_consent_required" });
    expect(M.oauth_google_admin_consent_required).toMatch(/administrator must allow ohmail/);
    expect(saidOfReturn({ kind: "refused", reason: "consent_declined" }, "add").said).toEqual({
      ns: "mailboxes",
      key: "oauth_consent_declined",
    });
  });
});

describe("a Gmail mailbox whose Google sign-in ended", () => {
  const row = {
    id: id("mbx-g"),
    address: "mila@lichtgrat.example",
    provider: "gmail",
    authKind: "oauth",
    status: "error",
    errorCode: "auth",
    errorDetail: "OAUTH_INVALID_GRANT",
  } as const;

  it("says sign in again, not that Google refused an App Password", () => {
    expect(signsInWithAppPassword(row)).toBe(false);
    expect(
      mailboxErrorKey("auth", "OAUTH_INVALID_GRANT", undefined, undefined, false, { appPassword: false }).key,
    ).toBe("err_oauth_sign_in_again");
    const said: string[] = [];
    rowStateOf(row as never, {
      now: 0,
      stamps: { when: () => "", ago: () => ({ abs: "", rel: "" }), justNow: "" } as never,
      say: (s) => {
        said.push((s as { key: string }).key);
        return "";
      },
      figure: String,
      filer: "cloud",
      queued: false,
      importingSole: false,
    });
    expect(said).toContain("err_oauth_sign_in_again");
    expect(M.err_oauth_sign_in_again).toMatch(/Sign in again/);
    // An App Password mailbox keeps its own sentence.
    expect(mailboxErrorKey("auth", null, undefined, undefined, false, { appPassword: true }).key).toBe(
      "err_auth_gmail",
    );
    render(<p>{M.googleReconnect}</p>);
    expect(screen.getByText("Sign in again with Google")).toBeTruthy();
  });
});

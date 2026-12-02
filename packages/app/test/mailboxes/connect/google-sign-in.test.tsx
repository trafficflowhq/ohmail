/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { mailboxErrorKey } from "@ohmail/app-logic/mail-state/mailbox-error-key";
import { rowStateOf, signsInWithAppPassword } from "@ohmail/app-logic/mailboxes/pane/said";
import { saidOfReturn } from "@ohmail/app-logic/mailboxes/connect/refusal";
import { J, M, P, draw, fakeDoor, id } from "./support.js";

/**
 * GMAIL'S TWO WAYS IN, side by side: "Sign in with Google" where the managed service runs it, and the App
 * Password exactly as before. And what a Gmail mailbox signed in with Google says when Google ends the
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
  it("offers Sign in with Google first, with what Google may show, and the App Password beside it", async () => {
    const { door, of } = fakeDoor({ ways: BOTH, start: [{ ok: true, value: "leaving" }] });
    draw(door, { purpose: { kind: "join" } });
    await settle();
    press(GMAIL);
    expect(screen.queryByLabelText(J.appPasswordLabel)).toBeNull();
    expect(screen.getByText(M.googleOauthNote)).toBeTruthy();
    expect(screen.getByText(M.googleAppPasswordNote)).toBeTruthy();
    expect(screen.getByRole("button", { name: M.googleUseAppPassword })).toBeTruthy();
    // The App Password choice keeps today's two links beneath it.
    expect(screen.getByRole("link", { name: new RegExp(P.prereq_gmail) })).toBeTruthy();
    expect(screen.getByRole("link", { name: new RegExp(P.help_gmail) })).toBeTruthy();
    press(M.googleContinue);
    await settle();
    expect(of("start").map((call) => call.sent)).toEqual([{ provider: "google", purpose: "join" }]);
  });

  it("the App Password way is today's form, and Google's sign-in stays one press away", async () => {
    const { door, of } = fakeDoor({ ways: BOTH, start: [{ ok: true, value: "leaving" }] });
    draw(door, { purpose: { kind: "join" } });
    await settle();
    press(GMAIL);
    press(M.googleUseAppPassword);
    expect(screen.getByLabelText(J.appPasswordLabel)).toBeTruthy();
    expect(screen.getByText(P.note_gmail)).toBeTruthy();
    press(M.googleContinueInstead);
    await settle();
    expect(of("start").map((call) => call.sent)).toEqual([{ provider: "google", purpose: "join" }]);
  });

  it("where the sign-in is not run here, the Gmail tile is the App Password form it always was", async () => {
    const { door } = fakeDoor({ ways: { microsoft: { redirect: false, device: false } } });
    draw(door, { purpose: { kind: "join" } });
    await settle();
    press(GMAIL);
    expect(screen.getByLabelText(J.appPasswordLabel)).toBeTruthy();
    expect(screen.queryByRole("button", { name: M.googleContinue })).toBeNull();
    expect(screen.queryByRole("button", { name: M.googleContinueInstead })).toBeNull();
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

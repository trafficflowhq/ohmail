/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TextProvider } from "../../src/text/index.js";
import { SignInPage, type SignInDoor, type SignInFactor } from "../../src/doors/sign-in/index.js";
import en from "../../messages/doors.en.json" with { type: "json" };
import de from "../../messages/doors.de.json" with { type: "json" };

/**
 * A refused code at the sign-in's factor step is said for the factor on screen. An authenticator's code is
 * disposable, so the screen says it expires quickly; a recovery code is a saved list where each entry works once,
 * so the refusal says the entry is spent and points at another one from the list. The same sentence for both
 * teaches a person to chase an expiry their saved codes never had.
 */
const L = en.login;
const D = de.login;

function doorAt(factor: SignInFactor, refusal: { word: "bad_code" }): SignInDoor {
  const acts = {
    type: vi.fn(),
    begin: vi.fn(),
    passkey: vi.fn(),
    finish: vi.fn(),
    use: vi.fn(),
    restart: vi.fn(),
  };
  return {
    state: { at: "factor", factor, offered: ["code", "recovery"], busy: false, refusal },
    note: "managed-invite",
    continues: null,
    why: null,
    pending: { said: null, act: null, signingOut: false, again: acts.restart },
    fields: { email: "", password: "", code: "" },
    type: acts.type,
    begin: acts.begin,
    passkey: acts.passkey,
    finish: acts.finish,
    use: acts.use,
    restart: acts.restart,
    join: { href: "/join" },
    demo: { href: "/?demo=1" },
  };
}

function draw(door: SignInDoor, locale: "en" | "de") {
  return render(
    <TextProvider locale={locale} messages={(locale === "en" ? en : de) as never} timeZone="UTC">
      <SignInPage door={door} />
    </TextProvider>,
  );
}

afterEach(cleanup);

describe("the refused recovery code's sentence", () => {
  it("is not the authenticator's expiry advice: it says the entry is spent and points at the list", () => {
    draw(doorAt("recovery", { word: "bad_code" }), "en");
    const alert = screen.getByRole("alert").textContent;
    expect(alert).not.toBe(L.badCode);
    expect(alert).toBe(L.badRecovery);
    expect(alert).toContain("works once");
  });

  it("is the German catalogue's recovery sentence, not the expiring one", () => {
    draw(doorAt("recovery", { word: "bad_code" }), "de");
    const alert = screen.getByRole("alert").textContent;
    expect(alert).not.toBe(D.badCode);
    expect(alert).toBe(D.badRecovery);
  });

  it("an authenticator's refused code keeps the expiry sentence", () => {
    draw(doorAt("code", { word: "bad_code" }), "en");
    expect(screen.getByRole("alert").textContent).toBe(L.badCode);
  });
});

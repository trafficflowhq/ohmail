/** @vitest-environment jsdom */
import { afterEach, expect, it, vi } from "vitest";
import en from "../messages/en.json";
import de from "../messages/de.json";
import { fixturePassword, personalAt } from "../../../test/support/fixture-credentials.js";

const router = { push: vi.fn(), replace: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));

let unmount: (() => Promise<void>) | undefined;

afterEach(async () => {
  await unmount?.();
  unmount = undefined;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function mount(
  messages: typeof en,
  route: "request" | "complete" | "missing" | "join" | "invite",
  { reload = false, invalid = false, unusable = false, holdCheck }: {
    reload?: boolean;
    invalid?: boolean;
    unusable?: boolean;
    holdCheck?: Promise<void>;
  } = {},
) {
  await unmount?.();
  vi.resetModules();
  vi.stubEnv("NEXT_PUBLIC_API_BASE", "/api");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", vi.fn(async (input: unknown, init?: RequestInit) => {
    const path = String(input);
    const unauthenticated = /\/auth\/(session|refresh)$/.test(path);
    const checking = init?.body && JSON.parse(String(init.body)).checkOnly === true;
    if (checking && holdCheck) await holdCheck;
    if ((checking ? unusable : invalid) && path.endsWith("/password/reset/complete")) {
      return new Response('{"error":{"code":"invalid_token"}}', {
        status: 400,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(unauthenticated ? '{"error":{"code":"unauthorized"}}' : '{"status":"ok"}', {
      status: unauthenticated ? 401 : 200,
      headers: { "content-type": "application/json" },
    });
  }));
  const React = await import("react");
  vi.stubGlobal("React", React);
  const { act } = React;
  const { createRoot } = await import("react-dom/client");
  const { NextIntlClientProvider } = await import("next-intl");
  const { ForgotPasswordRoute } = await import("../app/(product)/forgot-password/ForgotPasswordRoute.js");
  const { ResetPasswordRoute } = await import("../app/(product)/reset-password/ResetPasswordRoute.js");
  const { JoinRoute } = await import("../app/(product)/join/JoinRoute.js");
  const join = route === "join" || route === "invite";
  const path = join ? "/join" : route === "request" ? "/forgot-password" : "/reset-password";
  if (!reload) {
    window.history.replaceState(null, "", route === "complete" ? `${path}?token=fixture` : path);
  }
  const screen = join
    ? React.createElement(JoinRoute, { initialCode: "", publicSignup: route === "join" })
    : route === "request"
      ? React.createElement(ForgotPasswordRoute)
      : React.createElement(ResetPasswordRoute, { initialToken: route === "complete" ? "fixture" : "" });
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  unmount = async () => {
    await act(async () => root.unmount());
    host.remove();
  };
  await act(async () => {
    root.render(React.createElement(NextIntlClientProvider, {
      locale: messages === de ? "de" : "en",
      messages,
      timeZone: "UTC",
      children: screen,
    }));
  });
  const field = (label: string) => host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
  return {
    text: () => host.textContent,
    signIn: () => [...host.querySelectorAll('a[href="/login"]')].map((a) => a.textContent),
    image: (label: string) => host.querySelector(`[role="img"][aria-label="${label}"]`),
    field,
    type: async (label: string, value: string) => {
      const input = field(label);
      expect(input).not.toBeNull();
      await act(async () => {
        Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(input, value);
        input!.dispatchEvent(new Event("input", { bubbles: true }));
      });
    },
    press: async (words: string) => {
      const button = [...host.querySelectorAll("button")].find((one) => one.textContent === words);
      expect(button, words).toBeDefined();
      await act(async () => button!.click());
    },
    asked: (door: string) =>
      vi.mocked(fetch).mock.calls
        .filter(([to]) => String(to).endsWith(door))
        .map(([, init]) => JSON.parse(String(init?.body)) as Record<string, unknown>),
    submit: async () => {
      const button = host.querySelector<HTMLButtonElement>('button[type="submit"]');
      expect(button).not.toBeNull();
      await act(async () => button!.click());
    },
  };
}

it("the reset request and its confirmation link back to sign-in from a direct visit", async () => {
  const ui = await mount(en, "request");
  expect(ui.signIn()).toEqual([en.passwordReset.signIn]);
  await ui.type(en.passwordReset.emailLabel, personalAt("fixture.customer", "example.invalid"));
  await ui.submit();
  expect(ui.text()).toContain(en.passwordReset.sendAgain);
  expect(ui.signIn()).toEqual([en.passwordReset.signIn]);
});

it("a mistyped address is put right from the page that says a link is on its way", async () => {
  const ui = await mount(en, "request");
  const onItsWay = (to: string) => en.passwordReset.sent.replace("{email}", to).replace(/\.$/, "");
  await ui.type(en.passwordReset.emailLabel, "lena@peple.test");
  await ui.submit();
  expect(ui.text()).toContain(onItsWay("lena@peple.test"));
  await ui.press(en.passwordReset.sendAgain);
  await ui.press(en.passwordReset.changeAddress);
  // The line is open again with what was typed, to be corrected and not typed anew.
  expect(ui.field(en.passwordReset.emailLabel)?.value).toBe("lena@peple.test");
  expect(document.activeElement, "the keyboard stands in the line").toBe(ui.field(en.passwordReset.emailLabel));
  // The second tap of a double tap meets Send: the address it was opened to change is not written to again.
  await ui.submit();
  // Nor is it another address for its capitals.
  await ui.type(en.passwordReset.emailLabel, "Lena@Peple.test");
  await ui.submit();
  await ui.type(en.passwordReset.emailLabel, "lena@peple.test");
  expect(ui.asked("/password/reset")).toHaveLength(2);
  expect(ui.field(en.passwordReset.emailLabel)?.value).toBe("lena@peple.test");
  await ui.type(en.passwordReset.emailLabel, "lena@people.test");
  await ui.submit();
  expect(ui.text()).toContain(onItsWay("lena@people.test"));
  expect(ui.asked("/password/reset").map((b) => b.email)).toEqual(["lena@peple.test", "lena@peple.test", "lena@people.test"]);
});

it.each([en, de])("a new link asked for within five minutes is not said to be on its way", async (words) => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.UTC(2026, 0, 5, 9));
  try {
    const ui = await mount(words, "request");
    await ui.type(words.passwordReset.emailLabel, "lena@people.test");
    await ui.submit();
    expect(ui.text()).toContain(words.passwordReset.expires);
    clock.mockReturnValue(Date.UTC(2026, 0, 5, 9, 4));
    await ui.press(words.passwordReset.sendAgain);
    expect(ui.text()).toContain(words.passwordReset.early);
    clock.mockReturnValue(Date.UTC(2026, 0, 5, 9, 5));
    await ui.press(words.passwordReset.sendAgain);
    expect(ui.text()).toContain(words.passwordReset.expires);
    expect(ui.text()).not.toContain(words.passwordReset.early);
  } finally {
    clock.mockRestore();
  }
});

it("the new-password form and its confirmation link back to sign-in in German", async () => {
  const ui = await mount(de, "complete");
  expect(ui.signIn()).toEqual([de.passwordReset.signIn]);
  const password = fixturePassword("password-reset-sign-in");
  await ui.type(de.passwordReset.passwordLabel, password);
  await ui.type(de.passwordReset.repeatLabel, password);
  await ui.submit();
  expect(ui.text()).toContain(de.passwordReset.doneLine);
  expect(ui.signIn()).toEqual([de.passwordReset.signIn]);
});

it("a reset link that cannot be used offers sign-in alongside a fresh link", async () => {
  const ui = await mount(en, "missing");
  expect(ui.text()).toContain(en.passwordReset.newLink);
  expect(ui.signIn()).toEqual([en.passwordReset.signIn]);
});

it("says the reset link is being checked before asking for passwords", async () => {
  const check = Promise.withResolvers<void>();
  const ui = await mount(en, "complete", { holdCheck: check.promise });
  const { act } = await import("react");
  try {
    expect(ui.text()).toContain("Your reset link is being checked");
    expect(ui.field(en.passwordReset.passwordLabel)).toBeNull();
  } finally {
    await act(async () => check.resolve());
  }
  expect(ui.field(en.passwordReset.passwordLabel)).not.toBeNull();
});

it("an unusable password reset link offers a fresh link before asking for passwords", async () => {
  const ui = await mount(en, "complete", { unusable: true });
  expect(ui.field(en.passwordReset.passwordLabel)).toBeNull();
  expect(ui.field(en.passwordReset.repeatLabel)).toBeNull();
  expect(ui.text()).toContain(en.passwordReset.newLink);
});

it.each([false, true])("a clean reset URL survives reload until the link is submitted (invalid: %s)", async (invalid) => {
  const form = await mount(en, "complete");
  expect(form.field(en.passwordReset.passwordLabel)).not.toBeNull();
  expect(window.location.search).toBe("");

  // The server supplies no link value after reloading the cleaned history entry.
  const reloaded = await mount(en, "missing", { reload: true, invalid });
  expect(reloaded.field(en.passwordReset.passwordLabel)).not.toBeNull();
  const password = fixturePassword("password-reset-reload");
  await reloaded.type(en.passwordReset.passwordLabel, password);
  await reloaded.type(en.passwordReset.repeatLabel, password);
  await reloaded.submit();
  expect(reloaded.text()).toContain(invalid ? en.passwordReset.newLink : en.passwordReset.doneLine);

  const finished = await mount(en, "missing", { reload: true });
  expect(finished.field(en.passwordReset.passwordLabel)).toBeNull();
  expect(finished.text()).toContain(en.passwordReset.newLink);
});

it("a direct invite-step visit offers sign-in", async () => {
  const ui = await mount(en, "invite");
  expect(ui.field(en.join.inviteLabel)).not.toBeNull();
  expect(ui.signIn()).toEqual([en.join.signIn]);
});

it.each([
  { messages: en, hint: "At least 12 characters, 9 to go.", label: "Password length: 3 of 12" },
  { messages: de, hint: "Mindestens 12 Zeichen, noch 9.", label: "Passwortlänge: 3 von 12" },
])("keeps the short password hint visible and described by the field ($label)", async ({ messages, hint, label }) => {
  const ui = await mount(messages, "join");
  const passwordLabel = messages.join.passwordLabel;
  await ui.type(passwordLabel, "abc");
  const field = ui.field(passwordLabel)!;
  const description = document.getElementById(field.getAttribute("aria-describedby") ?? "");
  expect(description?.textContent).toBe(hint);
  expect(ui.image(label)).not.toBeNull();
  await ui.type(passwordLabel, fixturePassword("signup-length"));
  expect(ui.text()).not.toContain(hint);
  expect(field.hasAttribute("aria-describedby")).toBe(false);
});

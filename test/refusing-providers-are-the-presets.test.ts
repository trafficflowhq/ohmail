import { describe, expect, it } from "vitest";
import { PROVIDERS } from "../packages/client-engine/src/providers.js";
import { renderTemplate } from "../packages/services/src/mail/templates.js";

/**
 * THE MAIL ABOUT A REFUSED SIGN-IN CALLS A PROVIDER AS THE APP DOES. The server's package may not import the
 * client's, so its short table of names stands beside the presets, and this holds the two together: every named
 * preset has its name there, and "app password" is said exactly where the preset takes one.
 */
describe("the providers a refused sign-in names", () => {
  it.each(PROVIDERS.filter((p) => !p.manual).map((p) => [p.id, p] as const))("%s", (_id, p) => {
    const since = Date.UTC(2026, 11, 14, 10, 58);
    const { text } = renderTemplate("sign_in_refused", {
      locale: "en", reminder: false, at: since, supportEmail: "help@ohmail.example",
      mailboxes: [{ address: "studio@brightloom.example", provider: p.id, byPassword: true, since }],
      mailboxUrl: "https://app.ohmail.app/login#/settings/mailboxes",
    });
    const said = /Since 14 December, (.+) no longer accepts the (app password|password) of this mailbox: studio@/.exec(text);
    expect(said, text).not.toBeNull();
    expect(`${p.account ?? ""} ${p.label}`).toContain(said![1]!);
    expect(said![2]).toBe(p.appPassword ? "app password" : "password");
  });
});

import { describe, expect, it } from "vitest";
import { GOOGLE_MAIL_REDIRECT_URI, googleMailRedirectUri } from "../src/deps.js";

/**
 * WHERE GOOGLE SENDS A MAILBOX SIGN-IN BACK. The managed service has one callback registered at
 * Google; a self-hosted server registers its own origin's, under the `/api` its proxy hands the API.
 */
describe("the Gmail sign-in's callback", () => {
  it("is the managed service's registered one there, whatever origin is set", () => {
    expect(googleMailRedirectUri("managed", "https://mail.example.test")).toBe(GOOGLE_MAIL_REDIRECT_URI);
    expect(GOOGLE_MAIL_REDIRECT_URI).toBe("https://api.ohmail.app/mail/oauth/google/callback");
  });

  it("is the operator's own origin on a self-hosted server, and none without one", () => {
    expect(googleMailRedirectUri("selfhost", "https://mail.example.test")).toBe("https://mail.example.test/api/mail/oauth/google/callback");
    expect(googleMailRedirectUri("selfhost", null)).toBeNull();
    expect(googleMailRedirectUri("selfhost", undefined)).toBeNull();
  });
});

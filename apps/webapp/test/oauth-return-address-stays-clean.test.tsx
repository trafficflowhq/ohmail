/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  installConfirmEnv,
  ISO,
  mountCloudShell,
  refresh204,
  rememberOwner,
  scriptRefresh,
  scriptSession,
  sessionFull,
  teardownConfirmEnv,
  tick,
} from "./fixtures/cloud-confirm-shell";
import type { MailboxDTO } from "../app/api-client";

const state = "STATE-1";
const code = "CODE-1";
const mailbox: MailboxDTO = {
  id: "mb-returned",
  provider: "gmail",
  address: ["returned", "example.invalid"].join("@"),
  authKind: "oauth",
  status: "connected",
  displayName: null,
  createdAt: ISO,
  lastSyncAt: ISO,
  organizerRole: "organizer",
  initialImportCompletedAt: ISO,
  organizeConsentedAt: ISO,
};
const json = (body: unknown): Response =>
  new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });

beforeEach(() => {
  // The real Cloud entry runs the return at module scope, once per page load.
  vi.resetModules();
  installConfirmEnv();
  rememberOwner();
  scriptRefresh(refresh204);
  scriptSession(sessionFull);
});
afterEach(async () => {
  await teardownConfirmEnv();
  window.history.replaceState(null, "", "/");
});

/**
 * THE ORDER A BUILT APP RUNS IN. The shell's module finishes the return and edits the address BEFORE Next's router
 * has mounted; the router then writes the address it loaded with back, and only afterwards takes edits made through
 * `history.replaceState`. Measured in a production build after a Google sign-in: `state` and `code` stood in the
 * address bar of a connected mailbox, and a reload posted the spent state again.
 */
describe("the address after Next's router has written its own", () => {
  it("loses the single-use values again once the shell has mounted, and nothing is posted twice", async () => {
    const loaded = `/mailbox?settings=mailboxes&oauth=pending&state=${state}&code=${code}&provider=google#/settings/mailboxes`;
    window.history.replaceState(null, "", loaded);
    const posts: string[] = [];
    const fixture = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      const url = new URL(String(input), window.location.origin);
      if (url.pathname === "/api/mail/oauth/google/complete") {
        posts.push(window.location.search);
        return json({ mailbox, created: true, returnTo: null });
      }
      if (url.pathname === "/api/account/access") return json({ metered: false });
      if (url.pathname === "/api/mailboxes" && (init?.method ?? "GET") === "GET") return json({ items: [mailbox] });
      return fixture(input, init);
    };
    // 1. The module runs: the return is finished from the query and the address edited, by the browser's own door.
    await import("../app/(product)/mailbox/CloudShell");
    expect(window.location.search).toBe("?settings=mailboxes");
    // 2. Next's router mounts: it writes back the address it loaded with, then takes later edits as its own.
    const nextState = { __NA: true };
    const replace = window.history.replaceState.bind(window.history);
    replace(nextState, "", loaded);
    let canonical = window.location.href;
    const integration = vi.spyOn(window.history, "replaceState").mockImplementation((data, unused, url) => {
      if (!data?.__NA && url != null) canonical = new URL(url, window.location.href).href;
      replace({ ...data, ...nextState }, unused, url);
    });
    try {
      // 3. The shell mounts under it.
      await mountCloudShell();
      await tick(3000);
      expect(window.location.search, "a sign-in's code and state stood in the address of a mounted app").toBe("?settings=mailboxes");
      expect(window.location.hash).toBe("#/settings/mailboxes");
      expect(canonical, "the router was not told: its next write puts the values back").toBe(window.location.href);
    } finally {
      integration.mockRestore();
    }
    expect(posts, "the completion ran more or less than once, or with the values still in the address").toEqual(["?settings=mailboxes"]);
  });
});

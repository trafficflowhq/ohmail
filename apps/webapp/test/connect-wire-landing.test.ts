/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONNECT_PURPOSES, type MailboxId } from "@ohmail/app-logic/mailboxes/connect/types";
import { NONE } from "@ohmail/app/host";

/**
 * WHERE A PROVIDER'S SIGN-IN LANDS, read on the web's own wire. The form says what it was opened for and never names
 * a landing; the wire maps it by a closed table, writes it down keyed to the ceremony before the browser leaves, and
 * the return reads it once. A forged or stale record lands in Settings.
 */
let mockAuthorize = "https://login.microsoftonline.com/common/oauth2/v2.0/authorize?client_id=x";
let mockStarts: { mailboxId?: string; returnTo?: string }[] = [];
let mockCompletes: { state: string; code: string; search: string }[] = [];
let mockStates: string[] = [];
let mockGoogleRefuses: unknown = null;

vi.mock("../app/api-client", async () => {
  const actual = await vi.importActual<typeof import("../app/api-client")>("../app/api-client");
  return {
    ...actual,
    apiConfigured: () => true,
    pendApiOwner: () => undefined,
    mailboxes: {
      ...actual.mailboxes,
      oauthAvailability: async () => ({ available: true, device: false }),
      oauthStart: async (b: { mailboxId?: string; returnTo?: string }) => {
        mockStarts.push(b);
        return { authorizeUrl: mockAuthorize, state: mockStates.shift() ?? "S-1" };
      },
      oauthComplete: async (b: { state: string; code: string }) => {
        mockCompletes.push({ ...b, search: window.location.search });
        return { mailbox: { id: "mb1", address: "person@contoso-com.example" }, created: true, returnTo: "/" };
      },
      googleStart: async (b: { mailboxId?: string; returnTo?: string }) => {
        mockStarts.push(b);
        return { authorizeUrl: mockAuthorize, state: mockStates.shift() ?? "S-1" };
      },
      googleComplete: async (b: { state: string; code: string }) => {
        mockCompletes.push({ ...b, search: window.location.search });
        if (mockGoogleRefuses !== null) throw mockGoogleRefuses;
        return { mailbox: { id: "mbx-7", address: "studio@brightloom.example" }, created: false, returnTo: "/" };
      },
    },
  };
});

const LANDINGS = ["settings", "join", "first-run"];
const RETURNS = ["/", "/join"];
const LANDING_KEY = (state: string) => `ohmail.oauth.landing.${state}`;
const settle = async (): Promise<void> => { for (let i = 0; i < 12; i += 1) await Promise.resolve(); };
/** What this tab wrote down for the start of `state`: where it lands and at which mailbox, without when. */
const stored = (state = "S-1"): Record<string, unknown> | null => {
  const raw = sessionStorage.getItem(LANDING_KEY(state));
  if (raw === null) return null;
  const { at, ...record } = JSON.parse(raw) as Record<string, unknown>;
  expect(typeof at).toBe("number");
  return record;
};

async function wireFor(returned: "join" | "page" = "page") {
  const left: string[] = [];
  const { webConnectWire } = await import("../app/(product)/mailbox/connect-wire");
  const wire = webConnectWire({ owner: () => "acct-1", returned, leave: (url) => void left.push(url) });
  if (wire.signIn === NONE) throw new Error("the web's wire signs in");
  return { signIn: wire.signIn, left };
}

beforeEach(() => {
  mockAuthorize = "https://login.microsoftonline.com/common/oauth2/v2.0/authorize?client_id=x";
  mockStarts = [];
  mockCompletes = [];
  mockStates = [];
  mockGoogleRefuses = null;
  sessionStorage.clear();
  window.history.replaceState(null, "", "/");
});
afterEach(async () => {
  const { resetOAuthReturn } = await import("../app/(product)/mailbox/oauth-return");
  resetOAuthReturn();
  vi.resetModules();
});

describe("a start writes down where it lands, from a closed table", () => {
  it.each(CONNECT_PURPOSES)("opened for %s: the landing is one of the three and the return path one of the two", async (purpose) => {
    const { LANDING_OF, RETURN_TO } = await import("../app/(product)/mailbox/connect-wire");
    const { signIn, left } = await wireFor();
    const answer = await signIn.start({ provider: "microsoft", purpose, stillWanted: () => true });
    expect(answer).toEqual({ ok: true, value: "leaving" });
    expect(LANDINGS).toContain(LANDING_OF[purpose]);
    expect(stored()).toEqual({ landing: LANDING_OF[purpose] });
    expect(RETURNS).toContain(mockStarts[0]!.returnTo);
    expect(mockStarts[0]!.returnTo).toBe(RETURN_TO[LANDING_OF[purpose]]);
    expect(left).toEqual([mockAuthorize]);
    expect(sessionStorage.getItem("ohmail.oauth.owner.S-1")).toBe("acct-1");
  });

  it("the join returns to the join, and everything else to Settings: no purpose starts the landing nothing started before", async () => {
    const { LANDING_OF } = await import("../app/(product)/mailbox/connect-wire");
    expect(LANDING_OF).toEqual({ join: "join", firstRun: "settings", add: "settings", edit: "settings", reconnect: "settings", standalone: "settings" });
  });

  it("a reconnect's mailbox rides the start, and nothing else of the form does", async () => {
    const { signIn } = await wireFor();
    await signIn.start({ provider: "microsoft", purpose: "reconnect", mailboxId: "mbx-7" as MailboxId, stillWanted: () => true });
    expect(mockStarts).toEqual([{ mailboxId: "mbx-7", returnTo: "/" }]);
    await signIn.start({ provider: "microsoft", purpose: "add", stillWanted: () => true });
    expect(mockStarts[1]).toEqual({ returnTo: "/" });
  });

  it("a press retired while the server answered records nothing and leaves nowhere", async () => {
    const { signIn, left } = await wireFor();
    expect(await signIn.start({ provider: "microsoft", purpose: "join", stillWanted: () => false })).toEqual({ ok: true, value: "retired" });
    expect(stored()).toBeNull();
    expect(sessionStorage.length).toBe(0);
    expect(left).toEqual([]);
  });

  it.each([
    "https://login.microsoftonline.com.evil.example/common/oauth2/v2.0/authorize",
    "http://login.microsoftonline.com/common/oauth2/v2.0/authorize",
    "https://user@login.microsoftonline.com/common/oauth2/v2.0/authorize",
    "javascript:alert(1)",
    "/relative/authorize",
    "",
  ])("an address to leave for that is not the provider's own records nothing and leaves nowhere: %s", async (authorize) => {
    mockAuthorize = authorize;
    const { signIn, left } = await wireFor();
    const answer = await signIn.start({ provider: "microsoft", purpose: "add", stillWanted: () => true });
    expect(answer.ok).toBe(false);
    expect(sessionStorage.length).toBe(0);
    expect(left).toEqual([]);
  });
});

describe("the return reads its landing once, and trusts nothing it finds", () => {
  async function comeBack(search: string) {
    window.history.replaceState(null, "", `/${search}`);
    const { beginOAuthReturn } = await import("../app/(product)/mailbox/oauth-return");
    beginOAuthReturn();
    await settle();
  }

  it.each([
    ['{"landing":"https://evil.example/"}'],
    ['{"landing":"/join"}'],
    ['{"landing":"admin"}'],
    ["{broken"],
    ['"join"'],
  ])("a forged or stale record lands in Settings: %s", async (record) => {
    sessionStorage.setItem(LANDING_KEY("S-9"), record);
    sessionStorage.setItem(LANDING_KEY("another-ceremony"), JSON.stringify({ landing: "join", at: 1 }));
    await comeBack("?oauth=pending&state=S-9&code=C-9");
    expect(window.location.hash).toBe("#/settings/mailboxes");
    expect(window.location.pathname).toBe("/");
    expect(new URLSearchParams(window.location.search).get("settings")).toBe("mailboxes");
  });

  it("the single-use values have left the address before the completion is sent", async () => {
    await comeBack("?oauth=pending&state=S-9&code=C-9");
    expect(mockCompletes).toHaveLength(1);
    expect(mockCompletes[0]).toMatchObject({ state: "S-9", code: "C-9" });
    for (const word of ["oauth", "state", "code", "S-9", "C-9"]) expect(mockCompletes[0]!.search).not.toContain(word);
  });

  it("an error return names no ceremony, and its reason is one of the four or the one honest fallback", async () => {
    await comeBack("?oauth=error&reason=%3Cimg%20src%3Dx%3E&state=S-9");
    const { signIn } = await wireFor();
    expect(signIn.returned.read()).toEqual({ kind: "refused", reason: "consent_failed" });
    expect(mockCompletes).toEqual([]);
    expect(window.location.search).not.toContain("reason");
  });

  it("a declined consent comes back as that word", async () => {
    await comeBack("?oauth=error&reason=consent_declined");
    const { signIn } = await wireFor();
    expect(signIn.returned.read()).toEqual({ kind: "refused", reason: "consent_declined" });
  });

  it("a finished one says connected, with the address the provider named", async () => {
    await comeBack("?oauth=pending&state=S-9&code=C-9");
    const { signIn } = await wireFor();
    expect(signIn.returned.read()).toEqual({ kind: "connected", created: true, address: "person@contoso-com.example" });
  });

  it("with no return, nothing came back", async () => {
    const { signIn } = await wireFor();
    expect(signIn.returned.read()).toBeNull();
  });
});

/**
 * A MAILBOX'S OWN SIGN-IN COMES BACK TO THAT MAILBOX. An existing mailbox starts Google's sign-in from its form; however
 * the person comes back, the address names it again, which is what opens its row and its form.
 */
describe("a sign-in started for one mailbox lands at that mailbox", () => {
  const HERE = "#/settings/mailboxes?mailbox=mbx-7";
  async function leaveFor(mailboxId: string | undefined) {
    mockAuthorize = "https://accounts.google.com/o/oauth2/v2/auth?client_id=x";
    const { signIn, left } = await wireFor();
    await signIn.start({
      provider: "google", purpose: "edit", stillWanted: () => true, ...(mailboxId ? { mailboxId: mailboxId as MailboxId } : {}),
    });
    expect(left).toHaveLength(1);
  }
  async function back(search: string) {
    window.history.replaceState(null, "", `/${search}`);
    const { beginOAuthReturn } = await import("../app/(product)/mailbox/oauth-return");
    beginOAuthReturn();
    await settle();
    return (await wireFor()).signIn.returned.read();
  }

  it("the address names the mailbox before the browser leaves, so Back comes to its form", async () => {
    await leaveFor("mbx-7");
    expect(window.location.hash).toBe(HERE);
    expect(mockStarts).toEqual([{ mailboxId: "mbx-7", returnTo: "/" }]);
  });

  it("connected: its row, and the outcome names it", async () => {
    await leaveFor("mbx-7");
    expect(await back("?oauth=pending&state=S-1&code=C-1&provider=google"))
      .toEqual({ kind: "connected", created: false, address: "studio@brightloom.example", mailbox: "mbx-7" });
    expect(window.location.hash).toBe(HERE);
  });

  it("a declined consent and an administrator's block come back to it", async () => {
    for (const reason of ["consent_declined", "admin_consent_required"]) {
      await leaveFor("mbx-7");
      expect(await back(`?oauth=error&reason=${reason}&state=S-1&provider=google`), reason)
        .toEqual({ kind: "refused", reason, provider: "google", mailbox: "mbx-7" });
      expect(window.location.hash, reason).toBe(HERE);
      (await import("../app/(product)/mailbox/oauth-return")).resetOAuthReturn();
    }
  });

  it("two starts in one tab each come back to their own mailbox, in whichever order, also when they were cancelled", async () => {
    const { resetOAuthReturn } = await import("../app/(product)/mailbox/oauth-return");
    for (const [first, second] of [["S-A", "S-B"], ["S-B", "S-A"]] as const) {
      for (const how of ["finished", "cancelled"] as const) {
        sessionStorage.clear();
        for (const [state, box] of [["S-A", "mbx-a"], ["S-B", "mbx-b"]] as const) {
          mockStates = [state];
          await leaveFor(box);
        }
        for (const state of [first, second]) {
          const came = await back(how === "finished" ? `?oauth=pending&state=${state}&code=C&provider=google`
            : `?oauth=error&reason=consent_declined&state=${state}&provider=google`);
          expect(came, `${how} ${state}`).toMatchObject({ mailbox: state === "S-A" ? "mbx-a" : "mbx-b" });
          expect(window.location.hash).toBe(`#/settings/mailboxes?mailbox=${state === "S-A" ? "mbx-a" : "mbx-b"}`);
          resetOAuthReturn();
        }
      }
    }
  });

  it("a return that names no start, or one this tab does not know, takes nobody's place, and the real one still finds its own", async () => {
    const { resetOAuthReturn } = await import("../app/(product)/mailbox/oauth-return");
    await leaveFor("mbx-7");
    for (const stray of ["error&reason=state_invalid", "error&reason=consent_declined&state=S-unknown", "pending", "pending&code=C-9"]) {
      expect(await back(`?oauth=${stray}&provider=google`), stray).not.toHaveProperty("mailbox");
      expect(window.location.hash, stray).toBe("#/settings/mailboxes");
      resetOAuthReturn();
    }
    // A start's own return without the code is still that start's.
    expect(await back("?oauth=pending&state=S-1&provider=google")).toMatchObject({ kind: "refused", reason: "state_invalid", mailbox: "mbx-7" });
    expect(window.location.hash).toBe(HERE);
  });

  it("another Google address is named as that, whatever sentence the server put to it", async () => {
    const { ApiError } = await import("../app/api-client");
    mockGoogleRefuses = new ApiError(409, "validation_failed", "A sentence in one language.", { reason: "oauth_address_mismatch" });
    await leaveFor("mbx-7");
    expect(await back("?oauth=pending&state=S-1&code=C-1&provider=google"))
      .toMatchObject({ kind: "failed", reason: "address_mismatch", provider: "google", mailbox: "mbx-7" });
    expect(window.location.hash).toBe(HERE);
  });

  it("a finish that failed is told by its reason, never by a sentence in the server's language; Microsoft's keeps its own", async () => {
    const { ApiError } = await import("../app/api-client");
    const { resetOAuthReturn } = await import("../app/(product)/mailbox/oauth-return");
    const English = "That took too long to complete. Start again from Settings.";
    for (const [err, reason, more] of [
      [new ApiError(400, "oauth_state_expired", English, { reason: "state_expired" }), "state_expired", {}],
      [new ApiError(400, "oauth_state_invalid", English, { reason: "state_spent" }), "state_spent", { calm: true }],
      [new ApiError(400, "oauth_state_invalid", English, { reason: "state_spent_connected" }), "state_spent_connected", { calm: true }],
      [new ApiError(409, "validation_failed", English, { reason: "mailbox_gone" }), "mailbox_gone", {}],
      [new ApiError(409, "validation_failed", English, { reason: "session_changed" }), "session_changed", {}],
      [new ApiError(500, "internal", English), null, {}],
      [new TypeError(English), null, {}],
    ] as const) {
      mockGoogleRefuses = err;
      await leaveFor("mbx-7");
      expect(await back("?oauth=pending&state=S-1&code=C-1&provider=google"), String(reason))
        .toEqual({ kind: "failed", reason, message: "", provider: "google", mailbox: "mbx-7", ...more });
      resetOAuthReturn();
    }
  });

  it("a page whose tab forgot, a record of another ceremony or a word that is no id lands on the list, naming none", async () => {
    await leaveFor("mbx-7");
    sessionStorage.clear();
    expect(await back("?oauth=pending&state=S-1&code=C-1&provider=google")).not.toHaveProperty("mailbox");
    expect(window.location.hash).toBe("#/settings/mailboxes");
    for (const [state, record] of [
      ["S-other", { landing: "settings", mailbox: "mbx-7", at: 1 }],
      ["S-1", { landing: "settings", mailbox: "../../x?y=1#z", at: 1 }],
      ["S-1", { landing: "settings", mailbox: 7, at: 1 }],
    ] as const) {
      (await import("../app/(product)/mailbox/oauth-return")).resetOAuthReturn();
      sessionStorage.clear();
      sessionStorage.setItem(LANDING_KEY(state), JSON.stringify(record));
      expect(await back("?oauth=pending&state=S-1&code=C-1&provider=google"), JSON.stringify(record)).not.toHaveProperty("mailbox");
      expect(window.location.hash).toBe("#/settings/mailboxes");
    }
  });

  it("a sign-in started for no mailbox names none", async () => {
    await leaveFor(undefined);
    expect(window.location.hash).toBe("");
    expect(stored()).toEqual({ landing: "settings" });
  });
});

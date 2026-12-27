/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NO_DETAILS } from "@ohmail/app-logic/mailboxes/connect/refusal";
import { secretOf } from "@ohmail/app-logic/mailboxes/connect/secret";
import type { MailboxId } from "@ohmail/app-logic/mailboxes/connect/types";
import { NONE } from "@ohmail/app/host";
import type { MailboxDTO } from "../app/api-client";
import { fakeDoor } from "../../../packages/app/test/mailboxes/connect/support.js";
import { drawPane, M } from "../../../packages/app/test/mailboxes/pane/support.js";
import sharedDe from "../../../packages/app/messages/mailboxes.de.json" with { type: "json" };
import sharedEn from "../../../packages/app/messages/mailboxes.en.json" with { type: "json" };
import webDe from "../messages/de.json" with { type: "json" };
import webEn from "../messages/en.json" with { type: "json" };

/**
 * THE WEB'S MAILBOXES WIRE over the server client: the pane's own calls. It never rejects; what the server refused is
 * read field by field; each verb reaches the route the shipped pane called, with the body it sent; an id that is no
 * id reaches no path; a row is narrowed at this seam and one whose id is none is dropped.
 */
type Sent = { route: string; args: unknown[] };
let mockSent: Sent[] = [];
let mockThrow: unknown = null;
let mockAnswer: unknown = null;
let mockSession: unknown = { user: { accountId: "acct-1", emailVerified: true }, scope: "full" };
let mockAccess: unknown = { metered: true, canAddMailbox: true, mailboxes: 5 };

vi.mock("../app/api-client", async () => {
  const actual = await vi.importActual<typeof import("../app/api-client")>("../app/api-client");
  const call = (route: string) => async (...args: unknown[]) => {
    mockSent.push({ route, args });
    if (mockThrow !== null) throw mockThrow;
    return mockAnswer;
  };
  return {
    ...actual,
    apiConfigured: () => true,
    auth: { ...actual.auth, session: async () => { if (mockSession instanceof Error) throw mockSession; return mockSession; } },
    account: { ...actual.account, access: async (o: unknown) => { mockSent.push({ route: "access", args: [o] }); if (mockAccess instanceof Error) throw mockAccess; return mockAccess; } },
    mailboxes: {
      ...actual.mailboxes,
      list: call("list"),
      resync: call("resync"),
      remove: call("remove"),
      erase: call("erase"),
      organizer: call("organizer"),
      organize: call("organize"),
      release: call("release"),
      dismissInboundQuiet: call("dismissInboundQuiet"),
      answerSenderName: call("answerSenderName"),
      selfCheck: call("selfCheck"),
      filings: call("filings"),
      retryFilings: call("retryFilings"),
      leaveFilings: call("leaveFilings"),
    },
  };
});

const ID = "0d3a8f1e-52c4-4c0e-9a7b-1f2e3d4c5b6a" as MailboxId;
const ADDRESS = "anna@lichtgrat.example";
const DTO: MailboxDTO = {
  id: ID,
  provider: "generic",
  address: ADDRESS,
  displayName: null,
  status: "connected",
  lastSyncAt: "2026-11-16T08:58:00.000Z",
  organizerRole: "organizer",
  createdAt: "2026-11-01T08:00:00.000Z",
} as MailboxDTO;

async function load() {
  const { ApiError } = await import("../app/api-client");
  const made = await import("../app/(product)/mailbox/mailboxes-wire");
  return { ApiError, ...made };
}

async function web() {
  const { webMailboxesWire, ApiError, toMailboxRow } = await load();
  const wire = webMailboxesWire();
  const member = <T,>(m: T | typeof NONE): T => {
    if (m === NONE) throw new Error("the web answers every member but the way out");
    return m;
  };
  return { wire, member, ApiError, toMailboxRow };
}

beforeEach(() => {
  mockSent = [];
  mockThrow = null;
  mockAnswer = null;
  mockSession = { user: { accountId: "acct-1", emailVerified: true }, scope: "full" };
  mockAccess = { metered: true, canAddMailbox: true, mailboxes: 5 };
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe("toMailboxRow narrows a row at the seam", () => {
  it("keeps the facts every part reads and the pane's own fields; absent stays absent and 0 stays 0", async () => {
    const { toMailboxRow } = await load();
    const r = toMailboxRow({ ...DTO, messageCount: 0, setAside: 2, retryCount: 3, failedAt: null, erasure: { remaining: 7 } } as MailboxDTO);
    expect(r).toMatchObject({
      id: ID, address: ADDRESS, provider: "generic", status: "connected", messageCount: 0, setAside: 2,
      retryCount: 3, failedAt: null, erasure: { remaining: 7 }, organizerRole: "organizer",
    });
    const bare = toMailboxRow(DTO)!;
    expect("messageCount" in bare).toBe(false);
    expect("erasure" in bare).toBe(false);
  });

  it.each([["../mailboxes"], ["a/b"], [""], [".."], ["mbx a"], ["x?y=1"]])("drops a row whose id %j is none", async (raw) => {
    const { toMailboxRow } = await load();
    expect(toMailboxRow({ ...DTO, id: raw } as MailboxDTO)).toBeNull();
  });

  it("the name a new letter may offer passes through; absent stays absent, as from an older server", async () => {
    const { toMailboxRow } = await load();
    expect(toMailboxRow({ ...DTO, senderNameOffer: "Mila Brunner" })).toMatchObject({ displayName: null, senderNameOffer: "Mila Brunner" });
    expect("senderNameOffer" in toMailboxRow(DTO)!).toBe(false);
  });

  it("an unknown role is read as an organizer, as every older server meant", async () => {
    const { toMailboxRow } = await load();
    expect(toMailboxRow({ ...DTO, organizerRole: "something-new" } as unknown as MailboxDTO)!.organizerRole).toBe("organizer");
  });
});

describe("the account's service status reaches every row of the list", () => {
  it("is carried by the second and third mailbox as by the first; absent where the server gives none", async () => {
    const { wire } = await web();
    const service = { state: "updating", since: "2026-11-16T08:46:00.000Z", until: "2026-11-16T09:46:00.000Z" };
    const ids = ["0d3a8f1e-52c4-4c0e-9a7b-1f2e3d4c5b6a", "1d3a8f1e-52c4-4c0e-9a7b-1f2e3d4c5b6a", "2d3a8f1e-52c4-4c0e-9a7b-1f2e3d4c5b6a"];
    mockAnswer = { items: ids.map((id, i) => ({ ...DTO, id, ...(i === 0 ? { status: "disabled" } : {}) })), service };
    const listed = await wire.list({ counts: false });
    expect(listed.ok && listed.value.map((r) => r.service)).toEqual([service, service, service]);

    mockAnswer = { items: ids.map((id) => ({ ...DTO, id })) };
    const plain = await wire.list({ counts: false });
    expect(plain.ok && plain.value.every((r) => !("service" in r))).toBe(true);
  });
});

describe("the answer to a new letter's question about the sender name", () => {
  it("goes to the mailbox asked as yes or no, no name with it, and answers the name that stands there", async () => {
    const { wire, member } = await web();
    const answer = member(wire.answerSenderName);
    mockAnswer = { ...DTO, displayName: "Mila Brunner" };
    expect(await answer(ID, true)).toEqual({ ok: true, value: { displayName: "Mila Brunner" } });
    mockAnswer = DTO;
    expect(await answer(ID, false)).toEqual({ ok: true, value: { displayName: null } });
    expect(mockSent).toEqual([
      { route: "answerSenderName", args: [ID, true] },
      { route: "answerSenderName", args: [ID, false] },
    ]);
  });

  it("a refusal and an id that is none are answers, never a throw", async () => {
    const { wire, member, ApiError } = await web();
    const answer = member(wire.answerSenderName);
    expect((await answer("../x" as MailboxId, false)).ok).toBe(false);
    expect(mockSent).toEqual([]);
    mockThrow = new ApiError(409, "conflict", "the name changed; ask again");
    expect(await answer(ID, true)).toMatchObject({ ok: false, refusal: { status: 409, code: "conflict" } });
  });
});

describe("the web app ships every word the mailboxes pane says", () => {
  it.each([
    ["English", webEn.mailboxes, sharedEn.mailboxes],
    ["German", webDe.mailboxes, sharedDe.mailboxes],
  ])("%s", (_name, shipped, said) => {
    expect(Object.keys(said).filter((key) => !(key in shipped))).toEqual([]);
    expect((shipped as Record<string, unknown>).syncCheckRequested).toBe(said.syncCheckRequested);
  });
});

describe("each verb reaches the route the shipped pane called, with its body", () => {
  it("keeps the time of a requested check and returns no receipt without check details", async () => {
    const { wire } = await web();
    const requestedAt = new Date(0).toISOString();
    mockAnswer = { status: "queued", readOnlyCheck: true, requestedAt };
    expect(await wire.resync(ID)).toEqual({ ok: true, value: { readOnlyCheck: true, requestedAt } });
    mockAnswer = { status: "queued", requestedAt };
    expect(await wire.resync(ID)).toEqual({ ok: true, value: { requestedAt } });
    mockAnswer = { status: "queued", readOnlyCheck: false, requestedAt: null };
    expect(await wire.resync(ID)).toEqual({ ok: true, value: null });
  });

  it("shows a settled receipt for a read-only check in Settings", async () => {
    const { wire, toMailboxRow } = await web();
    const reader = toMailboxRow({ ...DTO, organizerRole: "reader" })!;
    const view = drawPane({ ...wire, list: async () => ({ ok: true, value: [reader] }) }, {
      opened: ID,
    });
    await act(async () => {});

    mockAnswer = { status: "queued", readOnlyCheck: true };
    fireEvent.click(screen.getByRole("button", { name: M.syncNow }));
    await act(async () => {});

    expect(screen.queryAllByRole("status").map((status) => status.textContent))
      .toContain("Mailbox check requested.");
    expect(screen.getByRole("button", { name: M.syncNow }).hasAttribute("disabled")).toBe(false);
    expect(view.drained).toContain("refresh");
    expect(mockSent.filter((call) => call.route === "resync")).toEqual([{ route: "resync", args: [ID] }]);
  });

  it("the list asks for counts only when asked, and drops a row whose id is none", async () => {
    mockAnswer = { items: [DTO, { ...DTO, id: "../x" }] };
    const { wire } = await web();
    const listed = await wire.list({ counts: true });
    await wire.list({ counts: false });
    expect(mockSent.map((s) => s.args[0])).toEqual([{ counts: true }, {}]);
    expect(listed.ok && listed.value.map((r) => r.id)).toEqual([ID]);
  });

  it("re-sync, remove, organize here and stop name the mailbox alone; organize sends what the pane sent", async () => {
    const { wire, member } = await web();
    mockAnswer = { status: "queued" };
    expect(await wire.resync(ID)).toEqual({ ok: true, value: null });
    mockAnswer = undefined;
    expect(await member(wire.remove)(ID)).toEqual({ ok: true, value: null });
    mockAnswer = { outcome: "authorized", previousReason: "organized_elsewhere_cloud" };
    expect(await member(wire.organizeHere)(ID, {})).toEqual({ ok: true, value: { outcome: "authorized" } });
    mockAnswer = { outcome: "requested" };
    expect(await member(wire.stopOrganizing)(ID)).toEqual({ ok: true, value: { outcome: "requested" } });
    expect(mockSent).toEqual([
      { route: "resync", args: [ID] },
      { route: "remove", args: [ID] },
      { route: "organize", args: [ID] },
      { route: "release", args: [ID] },
    ]);
  });

  it("a password handed to organize here is opened only in that request's body, and nowhere else", async () => {
    const { wire, member } = await web();
    const marker = "zq-pane-MARKER-7Kd";
    mockAnswer = { outcome: "authorized", previousReason: "organized_elsewhere_cloud" };
    const answer = await member(wire.organizeHere)(ID, { password: secretOf(marker) });
    expect(mockSent).toEqual([{ route: "organize", args: [ID, { imap: { pass: marker } }] }]);
    expect(JSON.stringify(answer)).not.toContain(marker);
    mockThrow = new Error(marker);
    const refused = await member(wire.organizeHere)(ID, { password: secretOf(marker) });
    expect(JSON.stringify(refused)).not.toContain(marker);
  });

  it("erase sends the address exactly as typed, and its receipt names the mailbox asked", async () => {
    const { wire, member } = await web();
    mockAnswer = { erasing: true, mailboxId: ID, messages: 4, drafts: 1, draftsUnanchored: 0, retained: "kept" };
    expect(await member(wire.erase)(ID, ` ${ADDRESS} `)).toEqual({
      ok: true, value: { erasing: true, mailboxId: ID, messages: 4, drafts: 1, draftsUnanchored: 0 },
    });
    expect(mockSent).toEqual([{ route: "erase", args: [ID, ` ${ADDRESS} `] }]);
    mockAnswer = { erasing: false, mailboxId: "another", messages: 0, drafts: 0, draftsUnanchored: 0 };
    expect((await member(wire.erase)(ID, ADDRESS)).ok).toBe(false);
  });

  it("dismissing the forwarding notice answers the row it changed, narrowed", async () => {
    const { wire, member } = await web();
    mockAnswer = { ...DTO, inboundQuietDismissedAt: "2026-11-16T09:00:00.000Z" };
    const r = await member(wire.dismissForwardingNotice)(ID);
    expect(r.ok && r.value.inboundQuietDismissedAt).toBe("2026-11-16T09:00:00.000Z");
    expect(mockSent).toEqual([{ route: "dismissInboundQuiet", args: [ID] }]);
  });

  it("the filings and the check reach their routes", async () => {
    const { wire, member } = await web();
    mockAnswer = { reset: 2, skipped: 0 };
    const filings = member(wire.filings);
    await filings.read(ID);
    await filings.retry(ID, "ohmail/News");
    await filings.leave(ID, "ohmail/News", "2026-11-16T08:00:00.000Z");
    await member(wire.selfCheck)(ID);
    expect(mockSent.map((s) => s.route)).toEqual(["filings", "retryFilings", "leaveFilings", "selfCheck"]);
    expect(mockSent[2]!.args).toEqual([ID, "ohmail/News", "2026-11-16T08:00:00.000Z"]);
  });

  it("this shell changes mailboxes here: it hands no way out", async () => {
    const { wire } = await web();
    expect(wire.out).toBe(NONE);
  });
});

describe("an id that is no id reaches no path", () => {
  it.each([["../mailboxes"], ["a/b"], [".."], ["mbx%2F1"], [""]])("%j is refused before any request", async (raw) => {
    const { wire, member } = await web();
    const id = raw as MailboxId;
    const answers = [
      await wire.resync(id),
      await member(wire.remove)(id),
      await member(wire.erase)(id, ADDRESS),
      await member(wire.organizer)(id),
      await member(wire.organizeHere)(id, {}),
      await member(wire.stopOrganizing)(id),
      await member(wire.dismissForwardingNotice)(id),
      await member(wire.selfCheck)(id),
      await member(wire.filings).read(id),
    ];
    expect(answers.every((a) => !a.ok)).toBe(true);
    expect(mockSent).toEqual([]);
  });
});

describe("it never rejects, and a refusal is read field by field", () => {
  it("the server's refusal is its status, code and sentence; what it echoes in its details stays behind", async () => {
    const { wire, member, ApiError } = await web();
    mockThrow = new ApiError(403, "step_up_required", "Confirm it is you.", { reason: "window", echo: "anything sent" });
    const r = await member(wire.remove)(ID);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.refusal.status).toBe(403);
    expect(r.refusal.code).toBe("step_up_required");
    expect(JSON.stringify(r.refusal)).not.toContain("anything sent");
  });

  it("a refusal of organize here whose sentence repeats the password is its status and code alone", async () => {
    const { wire, member, ApiError } = await web();
    const marker = "zq-pane-MARKER-7Kd";
    mockThrow = new ApiError(400, "organize_refused", `The mail server would not take ${marker} for this mailbox.`);
    const r = await member(wire.organizeHere)(ID, { password: secretOf(marker) });
    expect(r).toEqual({
      ok: false,
      refusal: { status: 400, code: "organize_refused", message: "", details: NO_DETAILS },
    });
    /* A sentence that repeats nothing sent is the server's own, as ever. */
    mockThrow = new ApiError(400, "organize_refused", "The mail server would not take it.");
    const said = await member(wire.organizeHere)(ID, { password: secretOf(marker) });
    expect(said.ok ? null : said.refusal.message).toBe("The mail server would not take it.");
  });

  it("a throw that is no server's answer is a refusal too, never a rejection", async () => {
    const { wire } = await web();
    mockThrow = new TypeError("the wire broke");
    await expect(wire.resync(ID)).resolves.toMatchObject({ ok: false });
    await expect(wire.list({ counts: false })).resolves.toMatchObject({ ok: false });
  });
});

describe("whether another mailbox may be connected: every unknown fails open", () => {
  it("a metered account's verdict and the session's proof", async () => {
    const { wire, member } = await web();
    expect(await member(wire.allowance)()).toEqual({
      ok: true, value: { emailVerified: true, access: { canAddMailbox: true, mailboxes: 5 } },
    });
    expect(mockSent).toEqual([{ route: "access", args: [{ fresh: true }] }]);
  });

  it("an unmetered host has nothing to block on", async () => {
    mockAccess = { metered: false };
    const { wire, member } = await web();
    expect(await member(wire.allowance)()).toEqual({
      ok: true, value: { emailVerified: true, access: { canAddMailbox: true, mailboxes: null } },
    });
  });

  it.each([
    { roster: "empty", items: [] },
    { roster: "populated", items: [DTO] },
  ])("an invited self-host user can connect from Mailboxes ($roster list)", async ({ items }) => {
    vi.stubEnv("NEXT_PUBLIC_OHMAIL_FLAVOR", "selfhost");
    vi.resetModules();
    mockSession = { user: { accountId: "acct-1", emailVerified: false }, scope: "full" };
    mockAccess = { metered: false };
    mockAnswer = { items };
    const { wire } = await web();
    const view = drawPane(wire, { connect: fakeDoor().door, service: "self" });
    await act(async () => {});

    expect(screen.queryByText(M.blocked_email_unverified)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: M.connect }));
    expect(view.went).toEqual(["add"]);
  });

  it("a managed account that has room still needs to confirm its email", async () => {
    vi.stubEnv("NEXT_PUBLIC_OHMAIL_FLAVOR", "managed");
    vi.resetModules();
    mockSession = { user: { accountId: "acct-1", emailVerified: false }, scope: "full" };
    mockAnswer = { items: [] };
    const { wire } = await web();
    drawPane(wire, { connect: fakeDoor().door });
    await act(async () => {});

    expect(screen.getByText(M.blocked_email_unverified)).toBeTruthy();
    expect(screen.queryByRole("button", { name: M.connect })).toBeNull();
  });

  it("an unreadable verdict, an unreadable session or a session not yet whole are unknown, never a block", async () => {
    mockAccess = new Error("down");
    mockSession = { user: { accountId: "acct-1", emailVerified: false }, scope: "enrollment" };
    const { wire, member } = await web();
    expect(await member(wire.allowance)()).toEqual({ ok: true, value: { emailVerified: null, access: null } });
    mockSession = new Error("down");
    expect(await member(wire.allowance)()).toEqual({ ok: true, value: { emailVerified: null, access: null } });
  });

  it("the allowance is asked again at every opening, so a paid account is not blocked twice", async () => {
    vi.stubEnv("NEXT_PUBLIC_OHMAIL_FLAVOR", "managed");
    vi.resetModules();
    mockAccess = { metered: true, canAddMailbox: true, mailboxes: 1 };
    mockAnswer = { items: [DTO] };
    const { wire } = await web();
    drawPane(wire, { connect: fakeDoor().door });
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: M.connect }));
    expect(
      screen.getByRole("dialog", { name: "1 of 1 mailboxes" }).textContent,
      "the full account was not shown its limit",
    ).toContain(M.limitLine);

    // The account pays and has room. The second opening must ask the server again, not hand
    // back the first account's answer: the pane's own tests cannot reach this wire, so the
    // meeting of the two stands here.
    cleanup();
    mockAccess = { metered: true, canAddMailbox: true, mailboxes: 5 };
    const second = drawPane(wire, { connect: fakeDoor().door });
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: M.connect }));
    expect(second.went, "the paid account is still blocked at its second opening").toEqual(["add"]);
    expect(
      mockSent.filter((s) => s.route === "access").map((s) => s.args),
      "the pane did not ask the allowance fresh at every opening",
    ).toEqual([
      [{ fresh: true }],
      [{ fresh: true }],
    ]);
  });
});

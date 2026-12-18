/** @vitest-environment jsdom */
import { expect, it, vi } from "vitest";
import * as shell from "./fixtures/cloud-confirm-shell";
import type { AccountAccess } from "../app/api-client";

it("keeps a cold page outside the mirror while access is pending and discards it on refusal", async () => {
  const { account, forgetAccess } = await import("../app/api-client");
  const start = await import("../app/bootstrap-answer");
  forgetAccess();
  shell.installConfirmEnv();
  shell.rememberOwner();
  localStorage.clear();
  sessionStorage.clear();
  window.ohmailPageEnabled = true;
  start.noteBootstrap(shell.ACCOUNT, true);
  const gate = Promise.withResolvers<AccountAccess>();
  const verdict = vi.spyOn(account, "access").mockReturnValue(gate.promise);
  const mounted = vi.spyOn(start, "usePageMarks");
  const ordinary = globalThis.fetch;
  const session = await shell.sessionFull().json();
  globalThis.fetch = async (input, init) => {
    if (!String(input).includes("/bootstrap?")) return ordinary(input, init);
    return Response.json({
      v: 1, part: "page", seq: "7", session,
      hello: { product: "ohmail", needsSetup: false, features: { bootstrap: 1 } },
      failed: [], rev: { mailboxes: "", consent: "", settings: "" },
      mail: { mirror: { mode: "snapshot", page: { asOfSeq: 7, changes: [], window: {}, nextCursor: null } } },
    }, { headers: { "x-ohmail-account": shell.ACCOUNT } });
  };
  try {
    await shell.mountCloudShell(undefined, undefined, { edgeOwner: shell.ACCOUNT, drawMail: "now" });
    await shell.tick(500);
    expect(verdict).toHaveBeenCalled();
    expect(start.starting()).toBe(true);
    expect(mounted).not.toHaveBeenCalled();
    gate.resolve({ metered: true, access: "refused", canAddMailbox: false, mailboxes: 0 });
    await shell.tick(500);
    expect(start.starting()).toBe(false);
    expect(await start.firstPage(shell.ACCOUNT, "snapshot")).toBeUndefined();
    expect(mounted).not.toHaveBeenCalled();
  } finally {
    delete window.ohmailPageEnabled;
    start.dropBootstrap();
    vi.restoreAllMocks();
    await shell.teardownConfirmEnv();
  }
}, 90000);

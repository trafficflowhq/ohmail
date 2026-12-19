/** @vitest-environment jsdom */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { IndexedDbMirrorStore } from "@ohmail/client-engine";
import { sliceOfDeclaration } from "./source-anchor.js";

/** The sign-out door's answer, as each case scripts it. Only `auth` is replaced (see the last describe). */
type Logout = typeof import("../app/api-client").auth.logout;
const mockLogout = vi.fn<Logout>(async () => {});
function mockClear() {
  document.cookie = "tf_owner=; Path=/; Max-Age=0";
  document.cookie = "tf_family=; Path=/; Max-Age=0";
}
function installPendingFamily() {
  document.cookie = "tf_family=fixture-family; Path=/";
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: { request: async (_name: string, _opts: unknown, run: () => Promise<unknown>) => run() },
  });
}

async function installMirrorInventory() {
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
  const mirror = new IndexedDbMirrorStore({ owner: "fixture-account" });
  await mirror.load();
  mirror.close();
}

afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "locks");
  document.cookie = "tf_family=; Path=/; Max-Age=0";
});
vi.mock("../app/api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../app/api-client")>()),
  auth: { logout: mockLogout, clearLogoutCookies: mockClear, armLogoutOnLeave: () => undefined },
}));

/**
 * SIGNING OUT HAS TO CLEAR THE MAIL THAT IS STILL ON THIS MACHINE.
 *
 * The sign-out door revokes the session and clears the cookies. It does not touch the
 * browser, and the browser is where the mail is: `IndexedDbMirrorStore` has persisted every
 * message, thread, tag and screener decision that came down `/sync`. A sign-out that leaves
 * that behind leaves a readable copy of the mailbox on a machine the user has just said
 * they are done with — which on a shared or borrowed computer is the entire reason they
 * pressed the button.
 *
 * Account-scoping the mirror closed the cross-account READ. This is the other half.
 *
 * The control now EXISTS — Settings → Account. It was written before the button, so that
 * when the button arrived the only wired path was already correct; the assertions below have
 * therefore been extended from "the helper is right" to "the helper is right AND something
 * reaches it", because a correct helper with no caller is what this file used to describe.
 */

// Repo-root relative, not `import.meta.url`: under jsdom that is not a file URL. The suite runs
// from the repo root.
const HERE = `${process.cwd()}/apps/webapp/test/`;
const APP = `${process.cwd()}/apps/webapp/app`;
const read = (p: string): string => readFileSync(`${HERE}${p}`, "utf8");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir).sort()) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const abs = `${dir}/${name}`;
    if (statSync(abs).isDirectory()) walk(abs, out);
    else if (/\.tsx?$/.test(name)) out.push(abs);
  }
  return out;
}

describe("signOut", () => {
  const src = read("../app/sign-out.ts");

  it("revokes the session AND wipes the local mirror", () => {
    // The door checks the press again after waiting for the cookie lock.
    expect(src).toMatch(/await auth\.logout\(\{ mayProceed, expectedFamily: family \?\? undefined, expectedAccount: departed \}\)/);
    expect(src).toMatch(/await clearAllMirrors\(owner\)/);
    expect(src).toContain('from "@ohmail/client-engine"');
  });

  it("keeps cleanup after a refusal and serializes the shared sweep", () => {
    const start = src.indexOf("const alreadyGone = status === 401 && coded;");
    const shared = src.indexOf("await forgetThisBrowser(departed, {", start);
    const scoped = src.indexOf('await forgetThisBrowser(departed, { only: true', shared);
    expect(start).toBeGreaterThan(-1);
    expect(shared).toBeGreaterThan(start);
    expect(scoped).toBeGreaterThan(shared);
    expect(src.slice(start, shared)).toContain("withSessionCookieLock(async () => {");
    expect(src.slice(shared, scoped)).toContain("{ requireLock: true }");
    expect(src).toMatch(/serverRefused,?\s*\}/);

    // THE DOOR'S ANSWER IS THE VERDICT: a 204, or a 401 in OUR envelope — the sign-out door saying
    // nothing in this jar names a live session, which is also what the retry after a blocked wipe
    // hears. Any 401 used to count, and `/auth/logout` answers 401 for a replaced access token
    // before it looks at the family. Behaviour below ("the door's answer is the verdict").
    expect(src).toMatch(/const alreadyGone = status === 401 && coded;/);
    expect(src).toMatch(/const coded = \(err as \{ wire\?: \{ coded\?: unknown \} \} \| null\)\?\.wire\?\.coded === true;/);
    // …and ONLY 401. This API answers 403 for refusals that leave the session alive — a step-up
    // gate, a suspension — so accepting it would report a completed sign-out over a credential
    // the next request still authenticates with.
    expect(src, "403 leaves the session live and is not already-gone").not.toMatch(/status === 403/);
    // Structural, not `instanceof`: a caller's test mocks `./api-client` with `{ auth }` alone,
    // so `ApiError` can be undefined at runtime and `x instanceof undefined` throws from inside
    // this catch — skipping the whole local cleanup. Found by watching that happen.
    // COMMENT-STRIPPED: the file explains the very shape it forbids, one line above the check.
    const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    expect(code, "instanceof would throw under a partial api-client mock")
      .not.toMatch(/instanceof ApiError/);
    expect(src).toMatch(/serverRefused = alreadyGone \? null :/);
  });

  it("ANSWERS whether the wipe landed — `void` was an unfalsifiable claim", () => {
    // An IndexedDB delete is BLOCKED, not failed, while any other connection holds the
    // database open. `clearAllMirrors` used to resolve on that and `signOut` returned `void`,
    // so "this browser holds no mail" was a sentence nobody could check. The result type is
    // what makes the pane able to tell the truth.
    expect(src).toMatch(/Promise<SignOutResult>/);
    // BOTH halves: nothing left, AND a browser that could actually be asked. An empty list from
    // one that can neither enumerate its databases nor keep a registry proves only that the two
    // names we already knew are gone — see `clearAllMirrors`'s own header.
    expect(src).toMatch(/cleared: local\.remaining\.length === 0 && local\.inventoryComplete/);
    expect(src).toMatch(/inventoryComplete: local\.inventoryComplete/);
    // …and the LOCAL half is one implementation both doors use, so erasure cannot drift from it.
    expect(src).toMatch(/export async function forgetThisBrowser/);
    // Its own sweep reads back: a localStorage removal can refuse, and these prefixes hold mail.
    // Narrowed to one account by the erased-account door; the sign-out arm is the whole sweep.
    expect(src).toMatch(/const durable = sweepFor\(only \? owner! : null, \[/);
    expect(src).toMatch(/if \(owner === null\) return dropLocalStorageKeys\(list\);/);
    expect(src).toMatch(/survivors\.push\(\.\.\.durable\.survivors\)/);
    // …and a jar that could not be WALKED cannot certify a clean browser either. It named no
    // survivors and that was read as "nothing survived", so a browser that refused to enumerate
    // localStorage during a sign-out earned a clean verdict over every draft still in it.
    expect(src).toMatch(/boot\.enumerated && durable\.enumerated/);
  });


  it("is the ONLY caller of auth.logout in the app", () => {
    // A second call site that skipped the wipe would silently re-open the hole, and it
    // would look completely reasonable in review.
    const offenders: string[] = [];
    for (const file of [...walk(APP), ...walk(`${process.cwd()}/packages/app-logic/src`), ...walk(`${process.cwd()}/packages/letter-body/src`)]) {
      if (file.endsWith("/sign-out.ts") || file.endsWith("/api-client.ts")) continue;
      const text = readFileSync(file, "utf8");
      if (/\bauth\.logout\s*\(/.test(text)) offenders.push(file.slice(process.cwd().length + 1));
    }
    expect(offenders, "call `signOut()` from app/sign-out.ts instead").toEqual([]);
  });
});

describe("the sign-out CONTROL is wired", () => {
  const account = readFileSync(`${APP}/(product)/mailbox/account-door.ts`, "utf8");
  const pane = readFileSync("packages/app/src/account/account/AccountPane.tsx", "utf8");
  const erase = readFileSync(`${APP}/(product)/account/delete/use-delete-account-door.ts`, "utf8");
  const erasePage = readFileSync("packages/app/src/doors/delete-account/DeleteAccountPage.tsx", "utf8");
  const body = sliceOfDeclaration(account, "accountDoor");
  /* THE ARMS AND THEIR ORDER LIVE IN ONE READER since the lock screen said them too
     (ACCESS-LOCK-REFUSED-SIGN-OUT-IS-SILENT): the pane asks it once and gates the navigation on
     its answer. The pins below read the reader for the order and the pane for the gate. */
  const reader = readFileSync(`${APP}/sign-out-trouble.ts`, "utf8");
  const stayReason = sliceOfDeclaration(readFileSync(`${APP}/sign-out.ts`, "utf8"), "signOutStayReason");

  it("Settings → Account reaches signOut, and does not call auth.logout itself", () => {
    // The helper existed for weeks with zero callers — correct, tested and unreachable. That
    // is the failure this asserts against, and it is the same shape as the refresh route and
    // `flagChanges`: built, verified, never wired.
    expect(account).toMatch(/import \{ [^}]*\bsignOutAndSettle\b[^}]* \} from "\.\.\/\.\.\/sign-out"/);
    expect(account).toMatch(/signOutAndSettle\(account, \{ expectedFamily: family \}\)/);
    expect(account).not.toMatch(/\bauth\.logout\s*\(/);
  });

  it("passes the storage owner, so the right mirror is the one wiped", () => {
    // `clearAllMirrors(undefined)` would be a best-effort sweep rather than this account's
    // database. The account is read from state that was loaded before the call.
    expect(body).toMatch(/named = \{ account: user\.accountId, family: familyId \?\? heldFamily \?\? undefined \}/);
    expect(body).toMatch(/const session = named \?\? confirmedSignOutSession\(\)/);
    expect(body).toMatch(/const \{ account, family \} = session;[\s\S]*signOutAndSettle\(account, \{ expectedFamily: family \}\)/);
  });

  it("leaves the SPA after signing out — the session is gone, the server must re-decide", () => {
    // A router push would keep the signed-in React tree alive on a dead session. This is the
    // same class of mistake as the resume `location.replace` that never re-requested.
    expect(account).toMatch(/window\.location\.assign\("\/"\)/);
  });

  it("`This cannot be undone` attaches to DELETION, not to being signed in", () => {
    // The sentence fused two unrelated answers — who you are signed in as, and that deleting
    // is permanent — so the permanence read as a property of the session. Split: the identity
    // line belongs to the card that acts on the session.
    const copy = JSON.parse(read("../messages/en.json")) as Record<string, Record<string, string>>;
    expect(copy.account!.lead).toBe("This cannot be undone.");
    expect(copy.account!.lead).not.toContain("{email}");
    expect(copy.account!.signedInAs).toContain("{email}");
    expect(copy.account!.signedInAs).not.toMatch(/undone/i);
  });

  it("a refused logout does NOT report a completed sign-out", () => {
    // `signOut` catches the server refusal and rides it out on the result, which is right: a
    // logout whose network call failed is still a person who asked to be signed out of this
    // browser, and the wipe must run. It does not license CLAIMING the session ended.
    // `tf_session` is HttpOnly and server-set — nothing this page can do expires it — so a
    // refused logout leaves a live credential the next reachable request authenticates with,
    // while this control's own copy says "Ends this session".
    expect(reader).toMatch(/if \(outcome\.serverRefused !== null\) return \{ key: "signOutServerRefused"/);
    expect(body).toMatch(/const stay = signOutStayReason\(outcome\);/);
    expect(stayReason).toMatch(/const trouble = signOutTrouble\(outcome\);/);
    expect(stayReason).toMatch(/trouble\.key === "signOutServerRefused"[\s\S]*?return null;/);
    // ── THE REFUSAL NOW LEAVES, FOR THE SIGN-IN PAGE THAT FINISHES IT ─────────────────────
    //
    // It used to stay on the pane and say so, over a mailbox the blocked client could no longer
    // use. The browser is wiped and marked `signed_out_pending`, so `/` never serves it the app or a
    // resume (`session-gate.ts`): it sends it to the sign-in page, which presents the session at the
    // sign-out door behind its form, on the confirm ladder. The pane claims nothing either way.
    const gate = body.indexOf("if (stay !== null) return stay;");
    const leave = body.indexOf("window.location.assign");
    expect(gate).toBeGreaterThan(-1);
    expect(leave, "leaving must come after the reader's gate").toBeGreaterThan(gate);
    expect(body.slice(gate, leave)).toMatch(/return stay;/);
    expect(body.slice(leave), "the press leaves for anything but the front door").toMatch(/window\.location\.assign\("\/"\)/);
    expect(pane, "the pane still claims to say the server refused").not.toContain('t("signOutServerRefused"');
    // …and it is finished where the form is, never behind a page with nothing on it: the sign-in
    // page asks the sign-out door under the marker, and so do the sign-up and confirmation pages one
    // link away (one hook, `pending-sign-out.tsx`); the splash never finishes a sign-out.
    const login = read("../app/(product)/login/use-sign-in-door.ts") + read("../app/(product)/login/SignInRoute.tsx");
    expect(login).toMatch(/if \(readOwnerMarker\(\)\.kind === "signed-out"\) \{\s*void pending\.finish\(/);
    const join = read("../app/(product)/join/use-join-door.ts") + read("../app/(product)/join/JoinRoute.tsx");
    const branch = join.indexOf('if (apiConfigured() && readOwnerMarker().kind === "signed-out") {');
    const finish = join.indexOf("void pending.finish(", branch);
    const back = join.indexOf("return () => { cancelled = true; };", finish);
    expect(branch, "the sign-up page never reads the marker").toBeGreaterThan(-1);
    expect(finish).toBeGreaterThan(branch);
    expect(join.indexOf("void bootstrap();", branch), "the sign-up page reads the session under a pending sign-out")
      .toBeGreaterThan(back);
    expect(back).toBeGreaterThan(finish);
    const verify = read("../app/(product)/verify-email/use-verify-door.ts") + read("../app/(product)/verify-email/VerifyRoute.tsx");
    expect(verify).toMatch(/void pending\.finish\(/);
    for (const [page, src] of [["sign-in", login], ["sign-up", join], ["confirmation", verify]] as const) {
      expect(src, `the ${page} page starts a ceremony beside the pending sign-out`).toMatch(/if \(!await pending\.settle\(\)\) return;/);
      // An old card says it itself; a door's route hands it to the page, which says it first among its refusals.
      expect(src, `the ${page} page does not say how the sign-out ended`)
        .toMatch(/<PendingSignOutSaid pending=\{pending\}|usePendingDoor\(c\.pending\)/);
    }
    // …and what it ends on is said there, in this pane's words, through the same reader.
    const said = read("../app/(product)/login/use-pending-door.ts");
    expect(said).toMatch(/ta\(pending\.said\.key, \{ reason: pending\.said\.reason \}\)/);
    const splash = read("../app/(product)/resume/use-resume-door.ts");
    expect(splash).not.toMatch(/import\(["']\.\.\/\.\.\/sign-out["']\)|from ["']\.\.\/\.\.\/sign-out(?:-trouble)?["']/);
    const copy = JSON.parse(read("../messages/en.json")) as Record<string, Record<string, string>>;
    expect(copy.account!.signOutServerRefused).toMatch(/could not be ended/i);
    expect(copy.account!.signOutServerRefused).toMatch(/Devices list/);
  });

  it("…and the two local failures get DIFFERENT sentences, because their remedies differ", () => {
    // A blocked wipe means another tab is holding the database: close it and press again. An
    // unverifiable inventory means nothing is holding anything — this browser simply will not
    // say what it has — and "close your other tabs" would be a false instruction.
    expect(reader).toMatch(/if \(!outcome\.cleared\) return \{ key: "signOutBlocked" \};/);
    expect(body).toMatch(/const stay = signOutStayReason\(outcome\);/);
    expect(stayReason).toMatch(/return trouble\.key === "signOutUnverified" \? "unverified" : "blocked";/);
    expect(reader).toMatch(/if \(!outcome\.inventoryComplete\) return \{ key: "signOutUnverified" \};/);
    expect(body).toContain("if (stay !== null) return stay;");
    expect(pane).toContain("t(ACCOUNT_REFUSALS.account[model.stayed].key)");
    expect(read("../../../packages/app/src/account/contract.ts")).toMatch(/unverified: at\("account", "signOutUnverified"\)/);
    // ── AND THE ORDER, because one of these is a SUBSET of the other ────────────────────────
    //
    // `cleared` is false whenever the inventory is partial, so checking `!cleared` first made
    // the unverifiable branch UNREACHABLE: every browser that could not say what it holds was
    // told another tab was holding its mail open, and the distinct remedy was dead code. This
    // guard once asserted both `if`s and both strings existed — which is exactly what it did
    // while that was true.
    const unverified = reader.indexOf("!outcome.inventoryComplete");
    const blocked = reader.indexOf("!outcome.cleared");
    expect(unverified, "the narrower case must be tested first").toBeGreaterThan(-1);
    expect(blocked).toBeGreaterThan(unverified);
    // …and it returns, so it cannot fall through into the broader one.
    expect(reader.slice(unverified, blocked)).toMatch(/return \{/);
    const copy = JSON.parse(read("../messages/en.json")) as Record<string, Record<string, string>>;
    expect(copy.account!.signOutUnverified).toMatch(/could not confirm/i);
    expect(copy.account!.signOutUnverified).not.toMatch(/other tabs/i);
    expect(copy.account!.signOutBlocked).toMatch(/other tabs/i);
    // …and the blocked sentence names BOTH causes it is used for. The verdict is a list of
    // NAMES, not of reasons: a survivor is either a tab holding the database open or a browser
    // that refused the delete, and "close your other tabs" alone hands the second case a remedy
    // that cannot work. It ends with the one that always does.
    expect(copy.account!.signOutBlocked).toMatch(/refused to delete it/i);
    expect(copy.account!.signOutBlocked).toMatch(/clear this site's data/i);
  });

  it("an erasure whose local wipe was BLOCKED says so beside its receipt", () => {
    // The worst instance of the class: the account is gone, so there is no ordinary retry flow
    // left to reach the surviving mailbox copy with, and the erasure screen is the last surface
    // the person will ever see for that account. The receipt still shows — refusing to show a
    // completed, irreversible act would be worse — and the sentence sits next to it.
    // The erased door's scope: this account's copy, never another account's in the browser.
    expect(erase).toMatch(/const local = await forgetThisBrowser\(owner, \{ only: true, erased: true \}\)/);
    expect(erase).toContain("setEraseMirrorBlocked(unclean)");
    // …and the verdict DEFAULTS to unclean. Initialising it clean made every exception before or
    // during the wipe read as a verified clean browser, on the one screen nobody can come back to.
    expect(erase).toMatch(/let unclean = true;/);
    // BOTH halves of the verdict — an empty list from a browser that cannot be asked what it
    // holds proves only that the names we already knew are gone.
    expect(erase).toMatch(/local\.remaining\.length > 0 \|\| !local\.inventoryComplete/);
    expect(erasePage).toMatch(/state\.unclean \? t\("erasedMirrorBlocked"\)/);
    const copy = JSON.parse(read("../messages/en.json")) as Record<string, Record<string, string>>;
    expect(copy.account!.erasedMirrorBlocked).toMatch(/could not be removed/i);
    expect(copy.account!.erasedMirrorBlocked).toMatch(/other tabs/i);
  });

  it("STAYS when the mail is still here — and says which server it is still on", () => {

    // ── WHAT THIS CASE USED TO ASSERT, AND WHY IT IS NOW WRONG ───────────────────────────
    //
    // It required a `catch` in this callback and the navigation to sit after it, on the rule
    // "no failure path strands the user signed in". That rule read the two halves of a
    // sign-out as one fact, and they are not: the LOCAL wipe and the SERVER revoke fail
    // independently and each has its own consequence. Leaving is correct only when BOTH
    // landed — a blocked wipe leaves mail on a borrowed computer, and a refused logout leaves
    // a live HttpOnly session this page cannot expire. `signOut` no longer throws at all (both
    // failures ride its result), so a `catch` here would be dead code standing in for a
    // property it no longer holds. Its sibling case above pins the server half.
    expect(body).toMatch(/const outcome = await signOutAndSettle\(account, \{ expectedFamily: family \}\)/);
    expect(reader).toMatch(/if \(!outcome\.cleared\) return \{ key: "signOutBlocked" \};/);
    expect(body).toMatch(/const stay = signOutStayReason\(outcome\);/);
    expect(stayReason).toMatch(/return trouble\.key === "signOutUnverified" \? "unverified" : "blocked";/);
    const gate = body.indexOf("if (stay !== null) return stay;");
    const leave = body.indexOf("window.location.assign");
    expect(gate, "the wipe verdict must be checked before leaving").toBeGreaterThan(-1);
    expect(leave, "and leaving must come after it").toBeGreaterThan(gate);
    // The blocked arm returns rather than falling through to the navigation…
    expect(body.slice(gate, leave)).toMatch(/return stay;/);
    // …and it SAYS SO. A stay with no sentence is a frozen button.
    expect(body).toContain("if (stay !== null) return stay;");
    expect(pane).toContain("t(ACCOUNT_REFUSALS.account[model.stayed].key)");
    expect(read("../../../packages/app/src/account/contract.ts")).toMatch(/blocked: at\("account", "signOutBlocked"\)/);
  });
});

/**
 * Every request that leaves while a case runs, none ever answered. Only the cache purge goes out
 * here (the door is the mocked `auth.logout`), and a confirmed sign-out must still resolve.
 */
const sent: Array<{ url: string; init?: RequestInit }> = [];
const purgesSent = (): number => sent.filter((s) => s.url === "/auth/refresh"
  && new Headers(s.init?.headers).get("x-ohmail-clear") === "cache").length;
function holdEveryRequest(): void {
  sent.length = 0;
  globalThis.fetch = vi.fn((input: unknown, init?: RequestInit) => {
    sent.push({ url: String(input), init });
    return new Promise<Response>(() => {});
  }) as unknown as typeof globalThis.fetch;
}

/**
 * THE DOOR'S ANSWER IS THE VERDICT, driven through the real `signOut` with only `auth` replaced.
 * A 204 or OUR 401 ends the session here; everything else — an uncoded 401, a bare `{ status }`
 * double, offline, a 403 — is a refusal: the pending marker, the blocked client, the pane's
 * sentence. The doubles say `coded` out loud, because a 401 without it must read as refused.
 * A confirmed answer asks for the cache clear once (the door's answer no longer carries it); a
 * refused one never does: on an older API the purge is a renewal, and the jar may still be live.
 */
describe("the door's answer is the verdict", () => {
  const ACCOUNT = "11111111-1111-4111-8111-111111111111";

  beforeEach(async () => {
    mockLogout.mockReset();
    installPendingFamily();
    holdEveryRequest();
    localStorage.clear();
    await installMirrorInventory();
    document.cookie = "tf_owner=; Path=/; Max-Age=0";
    (await import("../app/api-client")).bindApiOwner(null);
  });

  async function signOutAnswered(answer: "ok" | unknown) {
    if (answer === "ok") mockLogout.mockResolvedValueOnce(undefined);
    else mockLogout.mockRejectedValueOnce(answer);
    document.cookie = `tf_owner=${ACCOUNT}; Path=/`;
    const client = await import("../app/api-client");
    client.bindApiOwner(ACCOUNT);
    const { signOut } = await import("../app/sign-out");
    const before = purgesSent();
    const out = await signOut(ACCOUNT);
    const { readOwnerMarker } = await import("@ohmail/app-logic/storage/owner-cookie");
    return {
      serverRefused: out.serverRefused, marker: readOwnerMarker().kind,
      binding: client.apiOwnerBinding().kind, verdict: client.apiOwnerVerdict("/mailboxes"),
      purges: purgesSent() - before,
    };
  }

  const ENDED = { serverRefused: null, marker: "absent", binding: "public", verdict: "holds", purges: 1 };
  const REFUSED = {
    serverRefused: expect.any(String), marker: "signed-out", binding: "blocked", verdict: "signed-out", purges: 0,
  };

  it("a 204 ends it", async () => {
    const { calendarChoicesOf } = await import("@ohmail/client-engine");
    const { forgetOwner, readOwner, rememberOwner } = await import("@ohmail/app-logic/storage/owner-cookie");
    const { composeDraftKey, EMPTY_COMPOSE, writeComposeDraft } = await import("@ohmail/app-logic/writing/compose");
    const { CALENDAR_NOTICES_KEY, readCalendarNotices } = await import("../app/shell/notification-settings");
    const draftKey = composeDraftKey(ACCOUNT);
    const choices = { cal_alert: true, showTitles: false, summaryAt: 570 };
    writeComposeDraft({ ...EMPTY_COMPOSE, body: "An unfinished draft" }, ACCOUNT);
    expect(localStorage.getItem(draftKey)).toContain("An unfinished draft");
    localStorage.setItem(`${CALENDAR_NOTICES_KEY}.${ACCOUNT}`, JSON.stringify(choices));

    const visits = "ohmail:list-visits";
    const row = { key: ACCOUNT, id: "previous-letter", offset: 0, top: 80, footerOffset: null };
    sessionStorage.setItem(visits, JSON.stringify({ previous: row }));
    try {
      expect(sessionStorage.getItem(visits)).toContain(ACCOUNT);
      expect(await signOutAnswered("ok")).toEqual(ENDED);
      expect(sessionStorage.getItem(visits)).toBeNull();
    } finally {
      sessionStorage.removeItem(visits);
    }
    expect(mockLogout).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(draftKey)).toBeNull();

    try {
      rememberOwner("another-account");
      expect(readOwner()).toBe("another-account");
      expect(readCalendarNotices("another-account")).toBeNull();
      const retained = readCalendarNotices(ACCOUNT);
      expect(retained).toEqual(choices);
      expect(calendarChoicesOf(retained, { ohcalPhone: false })).toMatchObject(choices);
    } finally {
      forgetOwner();
    }
  });

  it("the tab's late-answer watch notes go with the session, every account's", async () => {
    const { SESSION_WATCH_PREFIX } = await import("../app/session-refresh");
    const notes = (): string[] => Array.from({ length: sessionStorage.length }, (_, i) => sessionStorage.key(i)!)
      .filter((k) => k.startsWith(SESSION_WATCH_PREFIX));
    sessionStorage.setItem(`${SESSION_WATCH_PREFIX}${ACCOUNT}`,
      JSON.stringify({ mark: "00000000", name: "w-renewal", at: Date.now(), account: ACCOUNT }));
    sessionStorage.setItem(`${SESSION_WATCH_PREFIX}acct_other`, "{}");
    expect(notes(), "the control: two notes in the tab").toHaveLength(2);
    expect(await signOutAnswered("ok")).toEqual(ENDED);
    expect(notes(), "a late-answer watch note survived the sign-out").toEqual([]);
  });

  it("the splash's sentence left for the other tabs goes with the session", async () => {
    const { SHARED_NOTE_KEY, shareSignedOutNote, takeSharedSignedOutNote } = await import("../app/(product)/resume/signed-out-note");
    shareSignedOutNote("expired");
    expect(takeSharedSignedOutNote(), "the control: the sentence is there to take").toBe("expired");
    expect(await signOutAnswered("ok")).toEqual(ENDED);
    expect(localStorage.getItem(SHARED_NOTE_KEY), "the shared sentence survived the sign-out").toBeNull();
  });

  it("OUR 401 ends it — the door found nothing live to end and cleared the jar", async () => {
    const { ApiError } = await import("../app/api-client");
    expect(await signOutAnswered(new ApiError(401, "unauthorized", "nothing to sign out", undefined, { coded: true })))
      .toEqual(ENDED);
  });

  it("an UNCODED 401 is refused: something in front of us answered, not the door", async () => {
    const { ApiError } = await import("../app/api-client");
    expect(await signOutAnswered(new ApiError(401, "internal", "Unauthorized", undefined, { coded: false })))
      .toEqual(REFUSED);
    expect(await signOutAnswered({ status: 401 }), "a double with no envelope fact").toEqual(REFUSED);
  });

  it("offline is refused, and the marker says a sign-out is pending", async () => {
    const { ApiError, OFFLINE_CODE } = await import("../app/api-client");
    expect(await signOutAnswered(new ApiError(0, OFFLINE_CODE, "We could not reach ohmail."))).toEqual(REFUSED);
    expect(document.cookie).toContain("tf_owner=signed_out_pending");
  });

  it("a 403 is refused — it leaves the session alive", async () => {
    const { ApiError } = await import("../app/api-client");
    expect(await signOutAnswered(new ApiError(403, "csrf_failed", "csrf validation failed", undefined, { coded: true })))
      .toEqual(REFUSED);
  });

  /**
   * WHILE THE DOOR IS OUT the jar already says a sign-out is pending, so every gate reads it (the edge,
   * the manage hand-off, the sync gate, this client's verdict), and the account's other tabs were told.
   * The door's answer then settles it as ever.
   */
  async function whileTheDoorIsOut(answer: "ok" | unknown) {
    let open!: () => void;
    mockLogout.mockImplementationOnce(() => new Promise<void>((resolve, reject) => {
      open = () => (answer === "ok" ? resolve() : reject(answer));
    }));
    document.cookie = `tf_owner=${ACCOUNT}; Path=/`;
    const client = await import("../app/api-client");
    client.bindApiOwner(ACCOUNT);
    const { signedOutChannel } = await import("../app/signed-out-signal");
    const { readOwnerMarker } = await import("@ohmail/app-logic/storage/owner-cookie");
    const heard: unknown[] = [];
    const tab = new BroadcastChannel(signedOutChannel(ACCOUNT));
    tab.onmessage = (e: MessageEvent) => { heard.push(e.data); };
    try {
      const { signOut } = await import("../app/sign-out");
      const out = signOut(ACCOUNT);
      await vi.waitFor(() => expect(mockLogout).toHaveBeenCalledTimes(1));
      const marker = readOwnerMarker().kind;
      const verdict = client.apiOwnerVerdict("/mailboxes");
      await vi.waitFor(() => expect(heard, "the other tabs were not told while the door was out").toHaveLength(1));
      open();
      const result = await out;
      return { whileOut: { marker, verdict }, after: readOwnerMarker().kind, serverRefused: result.serverRefused };
    } finally {
      tab.close();
    }
  }

  it("the marker reads signed out and the other tabs are told before the door answers; a 204 then clears it", async () => {
    expect(await whileTheDoorIsOut("ok")).toEqual({
      whileOut: { marker: "signed-out", verdict: "signed-out" }, after: "absent", serverRefused: null,
    });
  });

  it("…and a refusal leaves it pending", async () => {
    const { ApiError, OFFLINE_CODE } = await import("../app/api-client");
    expect(await whileTheDoorIsOut(new ApiError(0, OFFLINE_CODE, "We could not reach ohmail."))).toEqual({
      whileOut: { marker: "signed-out", verdict: "signed-out" }, after: "signed-out", serverRefused: expect.any(String),
    });
  });
});

/**
 * THE SIGN-IN PAGE'S FINISHER passes a predicate: may this call still end the jar it started on? A
 * jar another tab signed in to while the door was out is not its to mark or wipe. A refusal leaves
 * the jar as it was, so a predicate that no longer holds after one means somebody else wrote it; the
 * door's own answer (204, its coded 401) clears the marker itself and is never read as that.
 */
describe("the finisher's predicate", () => {
  const PENDING = "signed_out_pending";
  const OTHER = "acct_signed_in_elsewhere";
  const JOURNAL = "ohmail.screener.intents.";
  const pending = (): boolean => document.cookie.split("; ").includes(`tf_owner=${PENDING}`);

  async function rememberPending() {
    const { PENDING_SIGN_OUT_KEY } = await import("../app/sign-out");
    localStorage.setItem(PENDING_SIGN_OUT_KEY, JSON.stringify({
      press: "fixture-press", account: "acct_left", family: "fixture-family",
    }));
  }

  beforeEach(async () => {
    mockLogout.mockReset();
    installPendingFamily();
    holdEveryRequest();
    localStorage.clear();
    await installMirrorInventory();
    document.cookie = `tf_owner=${PENDING}; Path=/`;
    await rememberPending();
    (await import("../app/api-client")).blockApiOwner();
  });

  it("is handed to the door, which asks it inside the cookie lock", async () => {
    mockLogout.mockImplementationOnce(async (opts) => {
      expect(opts?.mayProceed?.()).toBe(true);
      document.cookie = `tf_owner=${OTHER}; Path=/`;
      expect(opts?.mayProceed?.()).toBe(false);
      document.cookie = `tf_owner=${PENDING}; Path=/`;
    });
    const { signOut } = await import("../app/sign-out");
    await signOut(undefined, { mayProceed: pending });
    expect(mockLogout).toHaveBeenCalledTimes(1);
  });

  it("a refusal over a jar another tab signed in to answers null, and marks and sweeps nothing", async () => {
    const { ApiError, OFFLINE_CODE } = await import("../app/api-client");
    mockLogout.mockImplementationOnce(async () => {
      // The other tab's answer lands while this door is out.
      document.cookie = `tf_owner=${OTHER}; Path=/`;
      localStorage.setItem(`${JOURNAL}${OTHER}`, "[]");
      throw new ApiError(0, OFFLINE_CODE, "We could not reach ohmail.");
    });
    const { signOut } = await import("../app/sign-out");
    expect(await signOut(undefined, { mayProceed: pending }), "a refusal about somebody else's jar was reported").toBeNull();
    expect(document.cookie, "the other tab's session was marked pending").toContain(`tf_owner=${OTHER}`);
    expect(localStorage.getItem(`${JOURNAL}${OTHER}`), "the other tab's stores were swept").toBe("[]");
    expect(purgesSent(), "a purge over the other tab's live jar").toBe(0);
  });

  it("THE CONTROL — the same refusal over the jar it started on is reported, marked and swept as ever", async () => {
    const { ApiError, OFFLINE_CODE } = await import("../app/api-client");
    localStorage.setItem(`${JOURNAL}acct_left`, "[]");
    mockLogout.mockRejectedValueOnce(new ApiError(0, OFFLINE_CODE, "We could not reach ohmail."));
    const { signOut } = await import("../app/sign-out");
    const out = await signOut(undefined, { mayProceed: pending });
    expect(out?.serverRefused).toBe("We could not reach ohmail.");
    expect(pending()).toBe(true);
    expect(localStorage.getItem(`${JOURNAL}acct_left`)).toBeNull();
  });

  it("the door's own clear is never read as a jar that moved: 204 and its coded 401 run the local half", async () => {
    const { ApiError } = await import("../app/api-client");
    const { signOut } = await import("../app/sign-out");
    for (const answer of ["ok", new ApiError(401, "refresh_revoked", "revoked", undefined, { coded: true })] as const) {
      document.cookie = `tf_owner=${PENDING}; Path=/`;
      installPendingFamily();
      await rememberPending();
      localStorage.setItem(`${JOURNAL}acct_left`, "[]");
      mockLogout.mockImplementationOnce(async () => {
        if (answer !== "ok") throw answer;
      });
      const before = purgesSent();
      const out = await signOut(undefined, { mayProceed: pending });
      expect(out, `${answer === "ok" ? "a 204" : "a coded 401"} was read as a jar that moved`).not.toBeNull();
      expect(out!.serverRefused).toBeNull();
      expect(localStorage.getItem(`${JOURNAL}acct_left`), "the local half did not run").toBeNull();
      expect(purgesSent() - before, "the finished sign-out's cache clear").toBe(1);
    }
  });

  it("an ordinary refusal still wipes the local copy and leaves sign-out pending", async () => {
    const { ApiError, OFFLINE_CODE } = await import("../app/api-client");
    const key = `${JOURNAL}acct_left`;
    localStorage.setItem(key, "fixture");
    mockLogout.mockRejectedValueOnce(new ApiError(0, OFFLINE_CODE, "We could not reach ohmail."));
    const { signOut } = await import("../app/sign-out");
    const out = await signOut("acct_left");
    expect(out.serverRefused).toBe("We could not reach ohmail.");
    expect(pending()).toBe(true);
    expect(localStorage.getItem(key)).toBeNull();
  });
});

/**
 * THE REVOKE DOOR'S REACH (`revoked-door.ts`), asked before each step of a one-account wipe: `account` takes that
 * account's own stores and leaves the jar's, which another session holds now; a reach that turns to `none` takes
 * nothing more. The door drops its own owed records; a whole sign-out sweeps them.
 */
describe("a one-account wipe takes only what its reach allows", () => {
  const A = "acct_A";
  const B = "acct_B";
  let engine: typeof import("@ohmail/client-engine");
  let k = { locks: "", notes: "", reply: "", minted: "", owed: "", told: "" };
  const ownKeys = (owner: string): string[] => [
    `${k.locks}${owner}`, `${k.notes}${owner}`, `ohmail.access.${owner}`, `ohmail.boot.ownAddresses.${owner}`,
    // What this browser has told of the account's devices: one account's numbers never go with another's.
    `${k.told}${owner}`,
    `ohmail.startVeto.${owner}`,
  ];
  const jarKeys = (): string[] => [`${k.reply}m-b`, k.minted];
  const left = (keys: string[]): string[] => keys.filter((key) => localStorage.getItem(key) !== null);

  beforeEach(async () => {
    vi.resetModules();
    localStorage.clear();
    holdEveryRequest();
    const { createRequire } = await import("node:module");
    const { resolve } = await import("node:path");
    const fake = createRequire(resolve("packages/client-engine/package.json"))("fake-indexeddb") as { IDBFactory: new () => IDBFactory };
    (globalThis as unknown as { indexedDB: IDBFactory }).indexedDB = new fake.IDBFactory();
    engine = await import("@ohmail/client-engine");
    k = {
      locks: (await import("@ohmail/app-logic/writing/send-lock")).SEND_LOCKS_PREFIX,
      notes: (await import("@ohmail/app-logic/writing/mail-send")).SENT_COPY_NOTES_PREFIX,
      reply: (await import("@ohmail/app-logic/writing/mail-send")).REPLY_DRAFT_PREFIX,
      minted: (await import("../app/session-refresh")).SESSION_MINTED_KEY,
      owed: (await import("../app/(product)/resume/signed-out-note")).REVOKE_OWED_PREFIX,
      told: (await import("@ohmail/app-logic/notices/use-notices")).TOLD_DEVICES_PREFIX,
    };
    for (const owner of [A, B]) {
      const store = new engine.IndexedDbMirrorStore({ owner });
      await store.load();
      await store.putLocal("message", "m1", { id: "m1", subject: `a letter of ${owner}` });
      store.close();
      for (const key of ownKeys(owner)) localStorage.setItem(key, "account data");
    }
    for (const key of [...jarKeys(), `${k.owed}${A}`]) localStorage.setItem(key, "{}");
    // Another account's session holds the jar now.
    document.cookie = `tf_owner=${B}; Path=/`;
  });
  afterEach(() => {
    vi.doUnmock("../app/shell/notification-settings");
    Reflect.deleteProperty(globalThis, "indexedDB");
    document.cookie = "tf_owner=; Path=/; Max-Age=0";
  });

  it("`account`: A's own keys and mirror go; the jar's keys, B's and the door's record stay", async () => {
    const { forgetThisBrowser } = await import("../app/sign-out");
    const out = await forgetThisBrowser(A, { only: true, reach: () => "account" });
    expect(left([...ownKeys(A), ...ownKeys(B), ...jarKeys(), `${k.owed}${A}`]))
      .toEqual([...ownKeys(B), ...jarKeys(), `${k.owed}${A}`]);
    expect([engine.holdsMirrorOf(A), engine.holdsMirrorOf(B), document.cookie.includes(`tf_owner=${B}`)]).toEqual([false, true, true]);
    expect(out.remaining).toEqual([]);
  });

  it("a reach that turns to `none` partway takes nothing more", async () => {
    let reach: "jar" | "none" = "jar";
    // A's session comes back while the wake registration is being revoked.
    vi.doMock("../app/shell/notification-settings", async (importOriginal: () => Promise<object>) => ({
      ...(await importOriginal()),
      revokeWakeRegistration: async () => { reach = "none"; return null; },
    }));
    vi.resetModules();
    const { forgetThisBrowser } = await import("../app/sign-out");
    await forgetThisBrowser(A, { only: true, reach: () => reach });
    const all = [...ownKeys(A), ...ownKeys(B), ...jarKeys()];
    expect([reach, left(all), engine.holdsMirrorOf(A), engine.holdsMirrorOf(B)], "the wipe went on past its reach")
      .toEqual(["none", all, true, true]);
  });

  it("a whole sign-out sweeps every revoke's record; a one-account wipe leaves them to the door", async () => {
    const records = [`${k.owed}${A}`, k.owed];
    localStorage.setItem(k.owed, "{}");
    const { forgetThisBrowser } = await import("../app/sign-out");
    await forgetThisBrowser(A, { only: true, revokeWake: false });
    expect(left(records), "a one-account wipe took the door's records").toEqual(records);
    await forgetThisBrowser(A, { only: true, erased: true, revokeWake: false });
    expect(left(records), "an erasure took the door's records").toEqual(records);
    await forgetThisBrowser(undefined, { revokeWake: false });
    expect(left(records), "a sign-out left a revoke's record").toEqual([]);
  });

  it("each account's preferences outlive a whole sign-out and a revoke; an erasure takes its own", async () => {
    const { RETIRED_ID_SETS, foldersOpenedKey, mailOriginalKey, searchSortKey } = await import("@ohmail/app-logic/storage/persisted-ui");
    const { seedNotNowKey } = await import("@ohmail/app-logic/mailboxes/first-run/seed-offer");
    const { readAfterVerb, writeAfterVerb } = await import("@ohmail/app-logic/press/after-verb");
    const prefs = (owner: string): string[] =>
      [searchSortKey(owner), seedNotNowKey(owner), foldersOpenedKey(owner), mailOriginalKey(owner)];
    for (const owner of [A, B]) {
      for (const key of prefs(owner)) localStorage.setItem(key, "a preference");
      writeAfterVerb("stay", owner);
    }
    // The sets an earlier build kept device-wide: every account's folder paths and message ids in one value.
    const retired = [...RETIRED_ID_SETS];
    for (const key of retired) localStorage.setItem(key, "[]");
    const kept = (owner: string) => [left(prefs(owner)).length, readAfterVerb(owner)];
    const { forgetThisBrowser } = await import("../app/sign-out");
    await forgetThisBrowser(undefined, { revokeWake: false });
    await forgetThisBrowser(A, { only: true, reach: () => "account" });
    expect([kept(A), left(retired)], "a sign-out or a revoke took A's preferences").toEqual([[4, "stay"], retired]);
    await forgetThisBrowser(A, { only: true, erased: true, revokeWake: false });
    expect([kept(A), kept(B), left(retired)], "an erasure kept A's preferences or the device-wide sets, or took B's")
      .toEqual([[0, "advance"], [4, "stay"], []]);
  });

  it("erases Calendar drafts by their mailbox when another letter has the erased account's id", async () => {
    const { newEventDraftKey } = await import("../../../packages/app/src/calendar/new-event-draft.js");
    const legacy = (owner: string, id: string) => `${newEventDraftKey(owner)}:letter:${id}`;
    const other = `${A}.other`;
    const removed = [newEventDraftKey(A), newEventDraftKey(A, "source"), legacy(A, "older")];
    const retained = [newEventDraftKey(other), newEventDraftKey(other, A), legacy(other, A)];
    for (const key of [...removed, ...retained]) localStorage.setItem(key, "Held event");
    const { forgetThisBrowser } = await import("../app/sign-out");
    await forgetThisBrowser(A, { only: true, erased: true, revokeWake: false });
    expect(left(removed)).toEqual([]);
    expect(left(retained)).toEqual(retained);
  });

  /* The jar's items that name an account: reply text under its owner, the face mirror and the push id beside one. */
  const FACE = ["ohmail.face.account", "ohmail.face.account.owner"];
  const PUSH = ["Id", "Endpoint", "Owner"].map((k) => `ohmail.notifications.subscription${k}`);
  /** The face mirror and the push id as the product leaves them, naming `who`, or nobody (an older build's). */
  function seedNamed(who: string | null): string[] {
    for (const key of [...FACE, ...PUSH]) localStorage.removeItem(key);
    for (const [key, value] of [[FACE[0], "mono"], [PUSH[0], "row-1"], [PUSH[1], "https://push.example/ep"]]) {
      localStorage.setItem(key!, value!);
    }
    if (who !== null) for (const key of [FACE[1]!, PUSH[2]!]) localStorage.setItem(key, who);
    return [...FACE, ...PUSH].filter((key) => localStorage.getItem(key) !== null);
  }
  /** A's and B's reply text, body and meta, through the real writer. */
  async function typeReplies(): Promise<typeof import("@ohmail/app-logic/writing/mail-send")> {
    const send = await import("@ohmail/app-logic/writing/mail-send");
    for (const owner of [A, B]) {
      send.writeReplyDraft(`m-of-${owner}`, { text: `words of ${owner}`, html: "" }, owner);
      send.writeReplyMeta(`m-of-${owner}`, { subject: `subject of ${owner}` }, owner);
    }
    return send;
  }
  const holding = (text: string): string[] =>
    Object.keys(localStorage).filter((key) => localStorage.getItem(key)!.includes(text));
  const repliesOf = (send: typeof import("@ohmail/app-logic/writing/mail-send"), owner: string): [string, string | undefined] =>
    [send.readReplyDraft(`m-of-${owner}`, owner).text, send.readReplyMeta(`m-of-${owner}`, owner).subject];

  it("`account`: A's reply text, face and push id go; B's reply text, an old key and what names B or nobody stay", async () => {
    const send = await typeReplies();
    const named = seedNamed(A);
    const { forgetThisBrowser } = await import("../app/sign-out");
    await forgetThisBrowser(A, { only: true, reach: () => "account" });
    expect([holding(`of ${A}`), left(named)], "A's reply text, face or push id stayed").toEqual([[], []]);
    expect(repliesOf(send, B), "B's reply text went with A").toEqual([`words of ${B}`, `subject of ${B}`]);
    expect(left(jarKeys()), "an old reply key or the session stamp went").toEqual(jarKeys());
    for (const who of [B, null]) {
      const kept = seedNamed(who);
      await forgetThisBrowser(A, { only: true, reach: () => "account" });
      expect(left(kept), `a face or push id naming ${who ?? "nobody"} went with A`).toEqual(kept);
    }
  });

  it("`jar`: the jar's items go whatever they name, and B's own reply text stays", async () => {
    const send = await typeReplies();
    const named = seedNamed(B);
    const { forgetThisBrowser } = await import("../app/sign-out");
    await forgetThisBrowser(A, { only: true, reach: () => "jar", revokeWake: false });
    expect([holding(`of ${A}`), left([...named, ...jarKeys()])]).toEqual([[], []]);
    expect(repliesOf(send, B), "B's reply text went with A's jar").toEqual([`words of ${B}`, `subject of ${B}`]);
  });

  it("a whole sign-out takes every account's reply text and both owner keys", async () => {
    await typeReplies();
    const named = seedNamed(A);
    const { forgetThisBrowser } = await import("../app/sign-out");
    await forgetThisBrowser(undefined, { revokeWake: false });
    expect([holding("words of"), holding("subject of"), left(named)]).toEqual([[], [], []]);
  });
});

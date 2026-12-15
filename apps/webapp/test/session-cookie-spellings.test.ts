/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { withoutComments } from "../../../scripts/lib/source-scan.mjs";

process.env.NEXT_PUBLIC_API_BASE = "/api";
const HERE = path.dirname(fileURLToPath(import.meta.url));
const A = "0b7e3a52-5d2b-4c7e-9a41-2f1d6c8e9a01";
const B = "7c1d9e40-3b6a-4f2e-8d15-9e0a4b7c2d33";

function stubCookie(value: string): void {
  Object.defineProperty(document, "cookie", { configurable: true, get: () => value, set: () => {} });
}
afterEach(() => {
  Reflect.deleteProperty(document, "cookie");
  vi.unstubAllGlobals();
});

it("enrolls and signs out in a secure context over local http", async () => {
  expect(location.protocol).toBe("http:");
  vi.stubGlobal("isSecureContext", true);
  const { captureEnrollment, bindApiOwner } = await import("../app/api-client");
  const { forgetOwner, markSignedOutPending, readOwnerMarker, ownerBeforePaint } =
    await import("@ohmail/app-logic/storage/owner-cookie");
  const jar = new Map([["__Host-tf_family", "fixture"], ["tf_owner", B]]);
  Object.defineProperty(document, "cookie", {
    configurable: true,
    get: () => Array.from(jar, ([name, value]) => `${name}=${value}`).join("; "),
    set(line: string) {
      const [pair = "", ...attributes] = line.split("; ");
      const [name = "", value = ""] = pair.split("=");
      if (name.startsWith("__Host-")) {
        expect(attributes).toContain("Secure");
        expect(attributes).toContain("Path=/");
      }
      if (attributes.includes("Max-Age=0")) jar.delete(name);
      else jar.set(name, value);
    },
  });
  try {
    expect(captureEnrollment(A, "fixture").mayProceed()).toBe(true);
    expect(readOwnerMarker()).toEqual({ kind: "account", id: A });
    expect(Function(`return ${ownerBeforePaint(A)}`)()).toBe(A);
    markSignedOutPending();
    expect(readOwnerMarker().kind).toBe("signed-out");
    forgetOwner();
    expect(readOwnerMarker().kind).toBe("absent");
  } finally {
    bindApiOwner(null);
  }
});

it("reads only the local marker in a nonsecure context", async () => {
  vi.stubGlobal("isSecureContext", false);
  const { readOwner, ownerBeforePaint } = await import("@ohmail/app-logic/storage/owner-cookie");
  stubCookie(`tf_owner=${A}; __Host-tf_owner=${B}`);
  expect(readOwner()).toBe(A);
  expect(Function(`return ${ownerBeforePaint(null)}`)()).toBe(A);
});

it("does not report a discarded account repair as successful", async () => {
  const { healOwner } = await import("@ohmail/app-logic/storage/owner-cookie");
  stubCookie("");
  expect(healOwner(A)).toBe(false);
});

it("reports a discarded fixture write", async () => {
  const { markPendingSignOut } = await import("./fixtures/sign-out-jar");
  stubCookie("");
  expect(() => markPendingSignOut(A)).toThrow("session cookie");
});

describe("the one reader", () => {
  it("trusts one current value despite repeated retired names and never resumes on the old names", async () => {
    const { cookieFromJar } = await import("@ohmail/app-logic/storage/cookie-jar");
    const { claimsSession } = await import("../app/session-gate");
    expect(cookieFromJar("tf_session=a; __Host-tf_session=b; tf_session=c", "tf_session")).toBe("b");
    expect(claimsSession("tf_session=a; tf_resume=b")).toBe(false);
  });

  it("refuses repeated credentials in either spelling regardless of order", async () => {
    const { cookieFromJar } = await import("@ohmail/app-logic/storage/cookie-jar");
    for (const name of ["tf_session", "tf_csrf", "tf_owner", "tf_resume", "tf_family", "tf_refresh"]) {
      for (const field of [name, `__Host-${name}`]) {
        expect(cookieFromJar(`${field}=first; ${field}=last`, name)).toBeNull();
        expect(cookieFromJar(`${field}=last; ${field}=first`, name)).toBeNull();
      }
    }
  });

  it("keeps the account language fallback for host-bound sessions", async () => {
    const { claimsSession } = await import("../app/session-gate");
    expect(claimsSession("other=1; __Host-tf_session=present")).toBe(true);
    expect(claimsSession("__Host-tf_resume=1")).toBe(true);
    expect(claimsSession("other=__Host-tf_resume; __Host-tf_resumed=1")).toBe(false);
  });

  it("prefers __Host-, ignores the bare name, and answers null for neither", async () => {
    const { cookieFromJar, cookieFromStore } = await import("@ohmail/app-logic/storage/cookie-jar");
    expect(cookieFromJar(`tf_session=old; __Host-tf_session=new`, "tf_session")).toBe("new");
    expect(cookieFromJar(`__Host-tf_session=new; tf_session=old`, "tf_session")).toBe("new");
    expect(cookieFromJar(`x=1; tf_session=old`, "tf_session")).toBeNull();
    expect(cookieFromJar(`tf_sessionx=no`, "tf_session")).toBeNull();
    const store = new Map([["tf_owner", { value: "bare" }], ["__Host-tf_owner", { value: "hosted" }]]);
    expect(cookieFromStore(store, "tf_owner")).toBe("hosted");
    expect(cookieFromStore(new Map([["tf_owner", { value: "bare" }]]), "tf_owner")).toBeNull();
  });

  it("the CSRF echo and the storage-owner marker read the __Host- spelling", async () => {
    vi.stubGlobal("isSecureContext", true);
    stubCookie(`tf_csrf=bare; __Host-tf_csrf=hosted`);
    const { csrfToken } = await import("../app/csrf.js");
    expect(csrfToken()).toBe("hosted");
    const { readOwner } = await import("@ohmail/app-logic/storage/owner-cookie");
    expect(readOwner(`tf_owner=${B}; __Host-tf_owner=${A}`)).toBe(A);
    expect(readOwner(`tf_owner=${B}`), "the retired marker carries no authority").toBeNull();
  });

  it("the account-page door sees a __Host- session: a prefetch answers 204, not the sign-in redirect", async () => {
    const { GET } = await import("../app/(product)/account/manage/route.js");
    const ask = (cookie?: string) => GET(new Request("https://ohmail.test/account/manage", {
      headers: { "sec-purpose": "prefetch", ...(cookie ? { cookie } : {}) },
    }));
    expect((await ask("__Host-tf_session=tok")).status).toBe(204);
    expect((await ask()).status, "control: no session at all is sent to sign in").toBe(307);
  });
});

/* ── THE CENSUS: no web code reads a session cookie by hand ─────────────────────────────────── */

const ROOTS = [
  path.join(HERE, "../app"), path.join(HERE, "../middleware.ts"), path.join(HERE, "../../../packages/app/src"),
  path.join(HERE, "../../../packages/app-logic/src"), path.join(HERE, "../../../packages/letter-body/src"),
];
const NAME = String.raw`(?:"tf_(?:session|refresh|csrf|resume|owner)"|SESSION_COOKIE|RESUME_COOKIE|OWNER_COOKIE)`;
const HAND_READ = new RegExp(String.raw`[!=]==\s*${NAME}|${NAME}\s*[!=]==|\bcookies(?:\(\))?\.(?:get|has)\(`, "g");

function sources(p: string): Array<{ file: string; text: string }> {
  if (fs.statSync(p).isFile()) return /\.tsx?$/.test(p) ? [{ file: path.relative(HERE, p), text: fs.readFileSync(p, "utf8") }] : [];
  return fs.readdirSync(p).flatMap((n) => sources(path.join(p, n)));
}
const handReads = (files: Array<{ file: string; text: string }>): string[] =>
  files.filter((f) => !f.file.endsWith("cookie-jar.ts"))
    .flatMap((f) => [...withoutComments(f.text).matchAll(HAND_READ)].map(() => f.file));

describe("census — the session cookies are read through the one reader", () => {
  const files = ROOTS.flatMap(sources);
  it("no hand-rolled read remains", () => {
    expect(files.length, "the census read no files").toBeGreaterThan(100);
    expect(handReads(files)).toEqual([]);
  });
  it("…and a planted one is counted (positive control)", () => {
    const planted = [{ file: "planted.ts", text: 'if (k === "tf_csrf") x(); const t = request.cookies.get(SESSION_COOKIE);\n' }];
    expect(handReads(planted)).toEqual(["planted.ts", "planted.ts"]);
  });
});

/**
 * Three parts of libraries leave the phone's engine because the one function it takes from each never reaches them:
 * the list of public domain endings, nodemailer's providers by name, and the date library behind launder's cleaners.
 * This file reads them out of the artifact's graph and drives the functions that stay beside the workspace's copies.
 */
import { rmSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildPhoneEngine, bundleProbe, REPO } from "../scripts/bundle-engine.mjs";

const require_ = createRequire(import.meta.url);

type Origins = { rpID: string; origin: string };
type Probe = {
  makeAuthConfig: (own: Origins) => Origins;
  smtpTransportOptions: (config: Record<string, unknown>) => Record<string, unknown>;
  naughtyHref: (href: string, options: Record<string, unknown>) => boolean;
  date: () => unknown;
};
let dir = "";
let phone: Probe;
beforeAll(async () => {
  const probe = await bundleProbe(
    `export { makeAuthConfig } from ${JSON.stringify(join(REPO, "packages/services/src/auth/config.ts"))};\n`
    + `export { smtpTransportOptions } from ${JSON.stringify(join(REPO, "packages/core/src/adapters/imap.ts"))};\n`
    + "import launder from \"launder\";\nexport const naughtyHref = launder.naughtyHref;\n"
    + "export const date = () => launder().formatDate(new Date());\n",
  );
  dir = probe.dir;
  const Module = require_("node:module") as { _load(req: string, parent: unknown, isMain: boolean): unknown };
  const original = Module._load;
  Module._load = function load(request: string, parent: unknown, isMain: boolean): unknown {
    // The two native modules of these paths; Node's answer for them, and nothing here dials.
    if (request === "react-native-tcp-socket") return require_("node:net");
    return request === "react-native-quick-crypto" ? require_("node:crypto") : original.call(this, request, parent, isMain);
  };
  try {
    phone = require_(probe.bundlePath) as Probe;
  } finally { Module._load = original; }
}, 120_000);
afterAll(() => { if (dir) rmSync(dir, { recursive: true, force: true }); });

it("the artifact carries none of the three, and their shims", async () => {
  const { inputs } = await buildPhoneEngine({ write: false });
  expect(inputs.filter((p: string) => /node_modules\/(tldts|tldts-core|dayjs)\/|nodemailer\/lib\/well-known\//.test(p))).toEqual([]);
  expect(inputs.filter((p: string) => /shims\/(tldts|dayjs|mail-providers-by-name)\.js$/.test(p))).toHaveLength(3);
}, 120_000);

describe("what stays answers as before", () => {
  it("the engine's one sign-in configuration is built without the list; a public name refuses", () => {
    const local = { rpID: "localhost", origin: "http://localhost" };
    expect(phone.makeAuthConfig(local)).toMatchObject(local);
    expect(() => phone.makeAuthConfig({ rpID: "mail.example.test", origin: "https://mail.example.test" })).toThrow(/no list of domain endings/);
  });

  it("a transport names its server and never a provider", () => {
    const options = phone.smtpTransportOptions({
      host: "imap.example.test", port: 993, secure: true, auth: { user: "u", pass: "p" },
      smtp: { host: "smtp.example.test", port: 465, secure: true, auth: { user: "u", pass: "p" } },
    });
    expect(options.host).toBe("smtp.example.test");
    expect(options).not.toHaveProperty("service");
    expect(options).not.toHaveProperty("url");
  });

  it("the link check answers as the workspace's, and a date refuses", () => {
    const real = createRequire(require_.resolve("sanitize-html"))("launder") as Probe;
    const options = { allowedSchemes: ["http", "https", "mailto"], allowProtocolRelative: false };
    for (const href of ["https://example.test/", "javascript:alert(1)", " JaVa\tScript:x", "//evil.example", "mailto:a@b", "/x", "data:text/html,x", "ht<!-- -->tp:x"]) {
      expect(phone.naughtyHref(href, options), href).toBe(real.naughtyHref(href, options));
    }
    expect(() => phone.date()).toThrow(/cleaning a date is not available/);
  });
});

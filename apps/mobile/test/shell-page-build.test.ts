/**
 * THE SHELL'S PAGE AS THE BUILD WRITES IT. The page every phone build ships carries the policy that
 * keeps it off the network and out of every frame, states it once, runs no inline script, and its
 * manifest names every file it may be served with that file's own digest.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import { afterAll, describe, expect, it,vi } from "vitest";
import type { WakePaneState } from "@ohmail/app-logic/phone/wake";
import type { ShellSession } from "../src/net/pairing";
import type { PhoneNameRow, ShellConfig, SwitchPlace } from "../src/shell/bridge-kinds";
import { HttpDoor } from "../src/shell/http-door";
import { BENCH_MARKER, buildShell, pageCatalogue, policyOf } from "../scripts/build-shell.mjs";
import { design } from "@ohmail/tokens/design";
import { CALENDAR_WAYS } from "@ohmail/app-logic/calendar/setup";

// Only this test build supplies the optional entry. Installed phones still omit it.
const preview=vi.hoisted(()=>({enabled:false}));
vi.mock("esbuild",async original=>{
  const api=await original<typeof import("esbuild")>();
  return {...api,build:(options:import("esbuild").BuildOptions)=>{
    if(!preview.enabled)return api.build(options);
    const registration:import("esbuild").Plugin={name:"calendar-views",setup(builder){
      builder.onLoad({filter:/mounted\.ohcal\.ts$/},args=>({
        contents:readFileSync(args.path,"utf8").replace("    calendar,",'    calendar: {...calendar, views:"mail-patterns"},'),
        loader:"ts",
      }));
    }};
    return api.build({...options,plugins:[registration,...(options.plugins??[])]});
  }};
});

const require_ = createRequire(resolve(process.cwd(), "package.json"));
const { chromium, expect: browserExpect } = require_("@playwright/test") as typeof import("@playwright/test");
/** A whole-day event's bounds in UTC, from its yyyy-mm-dd day. */
const dayStart = (day: string) => new Date(`${day}`).toISOString();
const dayEnd = (day: string) => new Date(Date.parse(day) + 86_400_000 - 1).toISOString();
/** The provider sign-in way the setup offers first, and the words its button says (the catalogue's). */
const SIGN_IN_WAY = CALENDAR_WAYS[0];
const WAY_WORDS = (JSON.parse(readFileSync(new URL("../../../packages/app/messages/calsetup.en.json", import.meta.url), "utf8")) as {
  calsetup: { way: Record<string, string> };
}).calsetup.way;

const POLICY =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; " +
  "connect-src 'none'; media-src 'none'; object-src 'none'; frame-src 'none'; worker-src 'none'; manifest-src 'none'; " +
  "base-uri 'none'; form-action 'none'";

const out = mkdtempSync(join(tmpdir(), "shell-page-"));
afterAll(() => rmSync(out, { recursive: true, force: true }));

describe("the shell's page", () => {
  it("carries one table of HTML characters, and the parser's reads a text as the readers' own does", async () => {
    const at = join(out, "entities");
    for (const app of ["ohmail", "ohcal"] as const) {
      const { inputs } = await buildShell({ out: at, app });
      expect(inputs.filter((path: string) => path.endsWith("/decode-data-html.js"))).toHaveLength(1);
    }
    const ours = (await import("entities/decode")).decodeHTMLStrict;
    const parser = createRequire(createRequire(import.meta.url).resolve("parse5"))("entities/decode") as { decodeHTMLStrict: typeof ours };
    const names = ["amp", "lt", "gt", "quot", "nbsp", "euro", "auml", "szlig", "notin", "NotEqualTilde", "copy", "hellip", "zwnj", "ThickSpace", "bne"];
    const its = readFileSync(createRequire(import.meta.url).resolve("parse5").replace(/dist.*$/, "package.json"), "utf8");
    expect((JSON.parse(its) as { version: string }).version, "another parser brings another table: compare again").toBe("7.3.0");
    const texts = names.flatMap((name) => [`&${name};`, `a&${name};b`, `&${name}`, `&amp;${name};`]);
    for (let code = 0; code < 0x3000; code += 1) texts.push(`&#${code};`, `&#x${code.toString(16)};`);
    texts.push("&#1114112;", "&#xD800;", "&#;", "&", "&&", "& amp;", "&notit;", "&lt&gt");
    for (const text of texts) expect(parser.decodeHTMLStrict(text), text).toBe(ours(text));
  }, 60_000);

  it("is built with the stated policy, once, and no inline script", async () => {
    const manifest = await buildShell({ out });
    const html = readFileSync(join(out, "index.html"), "utf8");
    expect(manifest.csp).toBe(POLICY);
    expect(html.match(/http-equiv="Content-Security-Policy"/g)).toHaveLength(1);
    expect(html).toContain(`content="${POLICY}"`);
    for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) {
      expect(m[1]).toMatch(/src="\.\/shell\.js"/);
      expect(m[2].trim()).toBe("");
    }
    // Its icon is in the page itself, so the web view asks the app for nothing but the listed files.
    expect(html.match(/<link rel="icon"[^>]*>/g)).toEqual(['<link rel="icon" href="data:,">']);
    const listed = Object.keys(manifest.files).sort();
    // Every file the build wrote, in its folders too (the font files the page's sheet names stand in `assets/`).
    const written = readdirSync(out, { recursive: true, withFileTypes: true }).filter((f) => f.isFile())
      .map((f) => relative(out, join(f.parentPath, f.name)).split("\\").join("/"));
    expect(listed).toEqual(written.filter((f) => f !== "shell.manifest.json").sort());
    for (const name of listed) {
      expect(manifest.files[name]).toBe(createHash("sha256").update(readFileSync(join(out, name))).digest("hex"));
    }
    expect(manifest.bench).toBe(false);
  }, 60_000);

  it.each(["ohmail", "ohcal"])("ships %s without native chunk requests by default", async (app) => {
    const built = await buildShell({ out, app });
    // The licence notes of what each program holds ship beside it, listed like every file, and the program names them.
    for (const program of ["shell.js", "door.js"]) {
      const notes = `${program}.LEGAL.txt`;
      expect(Object.keys(built.files)).toContain(notes);
      expect(readFileSync(join(out, notes), "utf8")).toContain("@license React");
      const source = readFileSync(join(out, program), "utf8");
      expect(source).toContain(notes);
      expect(source).not.toContain("@license");
    }
    expect(readFileSync(join(out, "shell.js.LEGAL.txt"), "utf8")).toContain("@license DOMPurify");
    expect(existsSync(join(out, "chunks"))).toBe(false);
    // Each page ships its one program and both separately selected languages.
    const scripts = Object.keys(built.files).filter((name) => name.endsWith(".js"));
    const expected = ["door.js", "shell.js"];
    for (const page of ["door", "shell"]) {
      for (const language of ["de", "en"]) {
        const prefix = page + "-" + language + "-";
        const file = scripts.find((name) => name.startsWith(prefix));
        expect(file).toBeDefined();
        const digest = createHash("sha256").update(readFileSync(join(out, file!))).digest("hex");
        expected.push(prefix + digest.slice(0, 16) + ".js");
      }
    }
    expect(scripts.sort()).toEqual(expected.sort());
  }, 60_000);

  it.each(["ohmail", "ohcal"])("packages every deferred %s view with the original policy and a verified digest", async (app) => {
    const root = mkdtempSync(join(tmpdir(), "shell-views-"));
    const page = join(root, "generated", "shell");
    const { shellPageOf } = require_("./apps/mobile/plugins/shell-assets.js");
    try {
      await buildShell({ out: page, app, splitting: true });
      const manifest = JSON.parse(readFileSync(join(page, "shell.manifest.json"), "utf8"));
      expect(shellPageOf(root, {}, app)).toBe(page);
      expect(manifest.csp).toBe(POLICY);
      const chunks = readdirSync(page, { recursive: true, encoding: "utf8" })
        .map((file) => file.split("\\").join("/"))
        .filter((file) => file.startsWith("chunks/") && file.endsWith(".js"));
      expect(chunks.length).toBeGreaterThan(0);
      expect(readdirSync(join(page, "chunks")).filter((name) => name.endsWith(".css"))).toEqual([]);
      for (const file of chunks) {
        const source = readFileSync(join(page, file));
        expect(manifest.files[file]).toBe(createHash("sha256").update(source).digest("hex"));
        expect(source.includes(BENCH_MARKER)).toBe(false);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);

  it("is the frame and its own files: nothing of today's shell or of the web app goes into it", async () => {
    const built = await buildShell({ out });
    expect(built.inputs.some((p: string) => p.startsWith("packages/app/src/frame/"))).toBe(true);
    expect(built.inputs.filter((p: string) => p.startsWith("apps/webapp/") || p.startsWith("apps/desktop/") || p.startsWith("apps/paired-page/"))).toEqual([]);
  }, 60_000);

  it("carries the bench's door only when built for the bench, and the app's build takes it only for the bench", async () => {
    const root = mkdtempSync(join(tmpdir(), "shell-bench-"));
    try {
      const page = join(root, "generated", "shell");
      const { shellPageOf } = require_("./apps/mobile/plugins/shell-assets.js") as { shellPageOf: (root: string, env: object) => string };
      expect((await buildShell({ out: page, bench: true })).bench).toBe(true);
      expect(readFileSync(join(page, "shell.js"), "utf8")).toContain(BENCH_MARKER);
      expect(() => shellPageOf(root, {})).toThrow(/emulator bench/);
      expect(shellPageOf(root, { OHMAIL_SHELL_BENCH: "1" })).toBe(page);
      expect((await buildShell({ out: page })).bench).toBe(false);
      expect(readFileSync(join(page, "shell.js"), "utf8")).not.toContain(BENCH_MARKER);
      expect(shellPageOf(root, {})).toBe(page);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);

  it("is built for one app, with that app's places, and the other app's build refuses it", async () => {
    const root = mkdtempSync(join(tmpdir(), "shell-app-"));
    try {
      const page = join(root, "generated", "shell");
      const { shellPageOf } = require_("./apps/mobile/plugins/shell-assets.js") as {
        shellPageOf: (root: string, env: object, app: string) => string;
      };
      const ohcal = await buildShell({ out: page, app: "ohcal" });
      expect(ohcal.app).toBe("ohcal");
      expect(ohcal.inputs).toContain("apps/mobile/web/src/mounted.ohcal.ts");
      expect(ohcal.inputs).not.toContain("apps/mobile/web/src/mounted.ohmail.ts");
      // The calendar's app starts without the mail's places, its reader and what reads an organizer's letters.
      for (const mail of ["mail/index.ts", "mail/MailGround.tsx", "mail/places.ts", "mail/reader-parts.ts", "calendar/use-later-letters.ts"])
        expect(ohcal.inputs, mail).not.toContain(`packages/app/src/${mail}`);
      expect(shellPageOf(root, {}, "ohcal")).toBe(page);
      expect(() => shellPageOf(root, {}, "ohmail")).toThrow(/built for "ohcal".*--app ohmail/);
      const ohmail = await buildShell({ out: page });
      expect(ohmail.app).toBe("ohmail");
      expect(ohmail.inputs).toContain("apps/mobile/web/src/mounted.ohmail.ts");
      expect(() => shellPageOf(root, {}, "ohcal")).toThrow(/built for "ohmail"/);
      // A page left from before the build named its app is a stale page: refused, never guessed.
      const file = join(page, "shell.manifest.json");
      const { app: _named, ...unnamed } = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
      writeFileSync(file, JSON.stringify(unnamed));
      expect(() => shellPageOf(root, {}, "ohmail")).toThrow(/no named app/);
      await expect(buildShell({ out: page, app: "ohcalendar" })).rejects.toThrow(/--app is "ohcalendar"/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);

  it("refuses a page whose policy would let it reach out, run inline script or say it twice", () => {
    const page = (policy: string) => `<meta http-equiv="Content-Security-Policy" content="${policy}">`;
    expect(policyOf(page(POLICY))).toBe(POLICY);
    expect(() => policyOf(page(POLICY.replace("connect-src 'none'", "connect-src *")))).toThrow(/connect-src 'none'/);
    expect(() => policyOf(page(POLICY.replace("script-src 'self'", "script-src 'self' 'unsafe-inline'")))).toThrow(/script-src 'self'/);
    expect(() => policyOf(page(POLICY.replace("frame-src 'none'; ", "")))).toThrow(/frame-src 'none'/);
    expect(() => policyOf(page(POLICY) + page(POLICY))).toThrow(/2 times/);
    expect(() => policyOf("<html></html>")).toThrow(/0 times/);
  });
});

/**
 * One file of the template `expo prebuild` makes the native projects from (`expo/template.tgz`, carried by this tree's
 * Expo), named for an app as prebuild names it: `HelloWorld` becomes the app's project name.
 */
function templateFile(name: string, app: string): string {
  const tar = gunzipSync(readFileSync(require_.resolve("expo/template.tgz")));
  for (let at = 0; at + 512 <= tar.length && tar[at] !== 0;) {
    const text = (from: number, to: number) => tar.subarray(at + from, at + to).toString("utf8").replace(/\0[\s\S]*$/, "");
    const size = Number.parseInt(text(124, 136).trim(), 8);
    if ([text(345, 500), text(0, 100)].filter(Boolean).join("/") === `package/${name}`) {
      return tar.subarray(at + 512, at + 512 + size).toString("utf8").replace(/HelloWorld/g, app).replace(/helloworld/g, app);
    }
    at += 512 + Math.ceil(size / 512) * 512;
  }
  throw new Error(`${name} is not in Expo's template`);
}

/**
 * THE PAGE IN THE iOS APP: the plugin's iOS mods run as `expo prebuild` runs them, over the project Expo's template makes.
 * The page's folder is copied beside the app's sources and referenced whole, as a folder, from the app's own group and
 * the app's resources, so the app carries it as `shell/`. A prebuild run again over the same project adds nothing twice.
 */
describe("the shell's page in the iOS app", () => {
  type Ref = { value: string; comment: string };
  type Pbx = {
    pbxGroupByName(name: string): { children: Ref[] };
    getPBXGroupByKey(key: string): { children: Ref[] } | undefined;
    getFirstProject(): { firstProject: { mainGroup: string } };
    pbxFileReferenceSection(): Record<string, { lastKnownFileType?: string; path?: string }>;
    pbxBuildFileSection(): Record<string, { fileRef?: string }>;
    pbxResourcesBuildPhaseObj(target: string): { files: Ref[] };
    getTarget(type: string): { uuid: string };
  };
  const plugins = require_("expo/config-plugins") as {
    compileModsAsync: (config: object, props: object) => Promise<object>;
    IOSConfig: { XcodeUtils: { getPbxproj(root: string): Pbx; unquote(value: string): string } };
  };
  const withShellAssets = require_("./apps/mobile/plugins/shell-assets.js") as (config: object) => object;

  for (const [app, id] of [["ohmail", "app.ohmail"], ["ohcal", "app.ohcal"]] as const) {
    it(`goes into ${app}'s own group and its resources, in the project Expo's template makes, once`, async () => {
      const root = mkdtempSync(join(tmpdir(), "shell-ios-"));
      try {
        mkdirSync(join(root, "ios", `${app}.xcodeproj`), { recursive: true });
        writeFileSync(join(root, "ios", `${app}.xcodeproj`, "project.pbxproj"), templateFile("ios/HelloWorld.xcodeproj/project.pbxproj", app));
        mkdirSync(join(root, "generated", "shell"), { recursive: true });
        writeFileSync(join(root, "generated", "shell", "shell.manifest.json"), JSON.stringify({ app, bench: false, files: {} }));
        for (let run = 0; run < 2; run += 1) {
          const config = withShellAssets({ name: app, slug: app, ios: { bundleIdentifier: id } });
          await plugins.compileModsAsync(config, { projectRoot: root, platforms: ["ios"] });
        }
        const { getPbxproj, unquote } = plugins.IOSConfig.XcodeUtils;
        const project = getPbxproj(root);
        const shell = project.pbxGroupByName(app).children.filter((child) => child.comment === "shell");
        expect(shell).toHaveLength(1);
        const ref = project.pbxFileReferenceSection()[shell[0]!.value]!;
        expect([ref.lastKnownFileType, unquote(ref.path!)]).toEqual(["folder", `${app}/shell`]);
        const resources = project.pbxResourcesBuildPhaseObj(project.getTarget("com.apple.product-type.application").uuid).files
          .map((file) => project.pbxBuildFileSection()[file.value]?.fileRef);
        expect(resources.filter((fileRef) => fileRef === shell[0]!.value)).toHaveLength(1);
        expect(existsSync(join(root, "ios", app, "shell", "shell.manifest.json"))).toBe(true);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }, 60_000);
  }

  // `pod install` adds the group ExpoModulesProviders/<app> to the main group. In an ios folder made before the plugin,
  // and listed before the app's own group, it is the first group of the app's name, and no `shell` reference exists yet.
  for (const [app, id] of [["ohmail", "app.ohmail"], ["ohcal", "app.ohcal"]] as const) {
    it(`goes into ${app}'s own group when the group pod install adds, of the same name, is listed first`, async () => {
      const root = mkdtempSync(join(tmpdir(), "shell-ios-"));
      try {
        let pbx = templateFile("ios/HelloWorld.xcodeproj/project.pbxproj", app);
        const mainGroup = /mainGroup = ([0-9A-F]{24});/.exec(pbx)![1]!;
        const providers = [
          "\t\t0A0000000000000000000001 /* ExpoModulesProviders */ = {", "\t\t\tisa = PBXGroup;", "\t\t\tchildren = (",
          `\t\t\t\t0A0000000000000000000002 /* ${app} */,`, "\t\t\t);", "\t\t\tname = ExpoModulesProviders;",
          "\t\t\tsourceTree = \"<group>\";", "\t\t};",
          `\t\t0A0000000000000000000002 /* ${app} */ = {`, "\t\t\tisa = PBXGroup;", "\t\t\tchildren = (", "\t\t\t);",
          `\t\t\tname = ${app};`, "\t\t\tsourceTree = \"<group>\";", "\t\t};",
        ].join("\n");
        pbx = pbx.replace("/* Begin PBXGroup section */\n", `/* Begin PBXGroup section */\n${providers}\n`);
        pbx = pbx.replace(`\t\t${mainGroup} = {\n\t\t\tisa = PBXGroup;\n\t\t\tchildren = (\n`, (head) => `${head}\t\t\t\t0A0000000000000000000001 /* ExpoModulesProviders */,\n`);
        mkdirSync(join(root, "ios", `${app}.xcodeproj`), { recursive: true });
        writeFileSync(join(root, "ios", `${app}.xcodeproj`, "project.pbxproj"), pbx);
        mkdirSync(join(root, "generated", "shell"), { recursive: true });
        writeFileSync(join(root, "generated", "shell", "shell.manifest.json"), JSON.stringify({ app, bench: false, files: {} }));
        const { getPbxproj, unquote } = plugins.IOSConfig.XcodeUtils;
        const before = getPbxproj(root);
        const top = before.getPBXGroupByKey(before.getFirstProject().firstProject.mainGroup)!.children;
        expect(top.filter((child) => child.comment === "ExpoModulesProviders")).toHaveLength(1);
        expect(before.pbxGroupByName(app)).toBe(before.getPBXGroupByKey("0A0000000000000000000002"));
        for (let run = 0; run < 2; run += 1) {
          const config = withShellAssets({ name: app, slug: app, ios: { bundleIdentifier: id } });
          await plugins.compileModsAsync(config, { projectRoot: root, platforms: ["ios"] });
        }
        const project = getPbxproj(root);
        const own = top.find((child) => child.comment === app)!;
        const shell = project.getPBXGroupByKey(own.value)!.children.filter((child) => child.comment === "shell");
        expect(shell).toHaveLength(1);
        const ref = project.pbxFileReferenceSection()[shell[0]!.value]!;
        expect([ref.lastKnownFileType, unquote(ref.path!)]).toEqual(["folder", `${app}/shell`]);
        expect(project.getPBXGroupByKey("0A0000000000000000000002")!.children).toEqual([]);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }, 60_000);
  }
});

/**
 * THE BUILT PAGE IN A REAL BROWSER, over a double of the native side: served as the native door serves it (the listed
 * files under `/shell/`, the policy as a header, 403 for anything else), with the bridge object the platform injects.
 * The page reads its words and its setting, mounts the frame, says it has drawn, and asks nothing of any address.
 */
function letterRow(page: import("@playwright/test").Page, options: { name: string | RegExp; exact?: boolean }) {
  const open = page.getByRole("button", options).and(page.locator(".oh-row-open"));
  return page.locator(".oh-row[data-listing]").filter({ has: open });
}

describe("the built page in a browser", () => {
  const CONFIG: Omit<ShellConfig, "language"> = {
    app: "ohmail", other: "here",
    scope: "p0123456789abcdef0123456789abcdef", accountId: "acct-1", setting: "managed", serverName: "mail.example",
    build: { version: "2.0.0", commit: "abc" }, place: null, oldCopy: "absent", notifications: "default",
    notices: ["ohbox", "screener", "pairing"],
    facts: { posture: { folds: [], hasFold: false }, insets: { top: 0, right: 0, bottom: 0, left: 0 }, keyboard: { height: 0 }, online: true },
  };

  /** What native's keeper reads for the live scope. */
  type KeptReading = { words: [string, string][]; refused: [string, string | null][] };
  type PhoneSettingsReading = {
    wake?: WakePaneState;
    names?: readonly PhoneNameRow[];
    refuseFirstNameRead?: boolean;
    refuseName?: string;
    withoutRandomUUID?: boolean;
    timezoneId?: string;
    rememberKeptWords?: boolean;
    appearance?: "light" | "dark";
  };
  type MailCopy = {
    accountId: string; subject: string; sender?: string;
    needsAction?: { place: string; reason: string; deadline: null };
    threadId?: string; messageIdHeader?: string; sent?: boolean; local?: boolean; folder?: string;
  };
  type Feeds = { snapshot: MailCopy[]; updates?: MailCopy[]; sentCopy?: { pendingId: string; landed: MailCopy } };

  /** The native side as the page sees it: answers by kind, records every kind and every http path asked. */
  function nativeDouble({ config, kept, settings, feeds, nativeHttp, replies }: {
    config: ShellConfig; kept: KeptReading; settings: PhoneSettingsReading; feeds?: Feeds; nativeHttp: boolean; replies: Readonly<Record<string, object>>;
  }) {
    if (settings.withoutRandomUUID) Object.defineProperty(crypto, "randomUUID", { configurable: true, value: undefined });
    const w = window as unknown as Record<string, unknown>;
    const asked: { kind: string; path?: string; method?: string; act?: string; place?: string; to?: SwitchPlace; do?: string; pane?: string; distributor?: string; mailboxId?: string; name?: string | null; took?: unknown; askId?: number }[] = [];
    const listeners: ((e: { data: string }) => void)[] = [];
    let { wake, names, refuseFirstNameRead } = settings;
    const replyCounts = new Map<string, number>();
    const reply = (message: object) => {
      setTimeout(() => { for (const l of listeners) l({ data: JSON.stringify(message) }); }, 0);
    };
    const changesOf = (rows: MailCopy[], start: number) => rows.map(({ accountId, subject, sender, threadId, messageIdHeader, sent, local, folder, needsAction }, index) => {
      const seq = start + index;
      const id = `message-${seq}`;
      const date = new Date().toISOString();
      return { type: "message", op: "create", seq, id, updatedAt: date, entity: {
        id, accountId, needsAction, mailboxId: "mailbox", threadId: threadId ?? null, messageIdHeader: messageIdHeader ?? null, local,
        from: { name: sender ?? "Fixture sender", address: ["sender", "example.invalid"].join("@") },
        to: [], cc: [], date, subject, snippet: "Preview", folder: folder ?? (sent ? "Sent" : "INBOX"), unread: !sent,
        hasAttachments: false, attachmentCount: 0, triage: null, labels: [], remoteContent: "none", updatedAt: date,
        sensitivity: { sensitive: false, category: null, no_ai: false, no_forward: false, no_kb: false, priority: false },
      } };
    });
    const answers: Record<string, () => object> = {
      kept: () => kept, config: () => config, keptRows: () => ({ rows: [], more: false }), keepRows: () => ({ kept: true }),
      keep: () => ({ kept: true }), http: () => ({ status: 503, headers: [["content-type", "application/json"]], body: { as: "text", text: "{\"error\":{\"code\":\"not_ready\"}}" } }),
    };
    const emit = (event: object) => {
      for (const receive of listeners) receive({ data: JSON.stringify(event) });
    };
    let holdAcknowledgement = false;
    let sentCopyLanded = false;
    let finishAcknowledgement: (() => void) | undefined;
    let finishExit: (() => void) | undefined;
    w.__native = {
      asked,
      network: (online:boolean) => emit({type:"network",epoch:"e1",online}),
      changeAppearance: (scheme: "light" | "dark") => emit({ type: "appearance", epoch: "e1", scheme }),
      landSentCopy: () => {
        sentCopyLanded = true;
        emit({ type: "wake", epoch: "e1", why: "push" });
      },
      back: (askId: number, delay = false) => {
        holdAcknowledgement = delay;
        emit({ type: "ask", epoch: "e1", askId, what: "back" });
      },
      finishAcknowledgement: () => finishAcknowledgement?.(),
      finishExit: () => finishExit?.(),
    };
    w.ohmailShell = {
      postMessage(text: string) {
        const m = JSON.parse(text) as (typeof asked)[number] & { id: number; epoch: string; act?: string; key: string; value: string | null };
        asked.push({ kind: m.kind, path: m.path, method: m.method, act: m.act, place: m.place, to: m.to, do: m.do, pane: m.pane, distributor: m.distributor, mailboxId: m.mailboxId, name: m.name, took: m.took, askId: m.askId });
        const envelope = { id: m.id, epoch: m.epoch, ok: true };
        if (m.kind === "config" && settings.appearance) {
          emit({ type: "appearance", epoch: m.epoch, scheme: settings.appearance });
        }
        if (settings.rememberKeptWords && (m.kind === "keep" || m.kind === "kept")) {
          const stored = "test.kept-words";
          const words = new Map<string, string>(JSON.parse(sessionStorage.getItem(stored) ?? "[]"));
          if (m.kind === "kept") {
            reply({ ...envelope, words: [...words], refused: [] });
          } else {
            if (m.value === null) words.delete(m.key);
            else words.set(m.key, m.value);
            sessionStorage.setItem(stored, JSON.stringify([...words]));
            reply({ ...envelope, kept: true });
          }
          return;
        }
        if (m.kind === "http" && nativeHttp) {
          const ask = w.__askNativeHttp as (request: object) => Promise<object>;
          void ask(m).then((answer) => {
            reply({ ...envelope, ...answer, ok: !("refused" in answer) });
          });
          return;
        }
        if (m.kind === "http" && (names || feeds)) {
          const [path, query] = m.path?.split("?") ?? [];
          if (path?.endsWith("/live-body") && new URLSearchParams(query).get("format") === "eml") {
            if (feeds?.sentCopy && path === `/messages/${feeds.sentCopy.pendingId}/live-body`) {
              reply({ ...envelope, status: 404, headers: [["content-type", "application/json"]],
                body: { as: "text", text: '{"error":{"code":"not_found"}}' } });
              return;
            }
            const raw = "Subject: Fixture letter\r\n\r\nOriginal words.\r\n";
            reply({ ...envelope, status: 200, headers: [["content-type", "application/octet-stream"]],
              body: { as: "b64", b64: btoa(raw) } });
            return;
          }
          const body = { text: "The fixture letter body" };
          const landed = sentCopyLanded ? feeds?.sentCopy : undefined;
          const response = path === "/sync/snapshot"
            ? { asOfSeq: 7, changes: changesOf(feeds?.snapshot ?? [], 1), nextCursor: null }
            : path === "/sync"
              ? { changes: { creates: changesOf(landed ? [landed.landed] : feeds?.updates ?? [], 8), updates: [],
                deletes: landed ? [{ type: "message", op: "delete", seq: 9, id: landed.pendingId, updatedAt: new Date().toISOString() }] : [], moves: [] },
                cursor: landed ? "OQ" : "OA", hasMore: false, serverTime: new Date().toISOString() }
              : path === "/messages/bodies"
                ? { items: (new URLSearchParams(query).get("ids") ?? "").split(",").map((messageId) => ({ messageId, ...body })) }
                : path?.endsWith("/body") ? body : null;
          if (response) {
            reply({ ...envelope, status: 200, headers: [["content-type", "application/json"]], body: { as: "text", text: JSON.stringify(response) } });
            return;
          }
        }
        if (m.kind === "phone.wake" && wake) {
          if (m.do === "read") {
            reply({ ...envelope, wake });
            return;
          }
          wake = m.do === "choose"
            ? { ...wake, chosen: m.distributor!, state: { k: "on" } }
            : { ...wake, chosen: null, state: { k: "no_distributor" } };
          reply(envelope);
          reply({ epoch: m.epoch, type: "wakePane", wake });
          return;
        }
        if (m.kind === "phone.name" && names) {
          if (m.do === "read") {
            if (refuseFirstNameRead) {
              refuseFirstNameRead = false;
              reply({ ...envelope, ok: false, refused: "notReady" });
            } else {
              reply({ ...envelope, rows: names });
            }
          } else if (m.name === settings.refuseName) {
            reply({ ...envelope, ok: false, refused: "notReady" });
          } else {
            const name = m.name ?? null;
            names = names.map((row) => row.id === m.mailboxId ? { ...row, name } : row);
            reply({ ...envelope, name });
          }
          return;
        }
        const key = m.kind === "http" ? `http:${m.method} ${m.path}` : `${m.kind}:${m.do ?? m.act ?? ""}`;
        const choices = replies[key];
        const at = replyCounts.get(key) ?? 0;
        replyCounts.set(key, at + 1);
        const response = (Array.isArray(choices) ? choices[Math.min(at, choices.length - 1)] : choices) ?? answers[m.kind]?.() ?? {};
        const answer = { ...envelope, ...(m.kind === "answer" ? { accepted: true } : response) };
        if (m.kind === "answer" && m.took === "held" && holdAcknowledgement) {
          holdAcknowledgement = false;
          finishAcknowledgement = () => emit(answer);
        } else if (m.kind === "answer" && m.took === "discard") {
          finishExit = () => emit(answer);
        } else {
          reply(answer);
        }
      },
      addEventListener(_t: string, l: (e: { data: string }) => void) { listeners.push(l); },
      removeEventListener() {},
    };
  }

  /**
   * The built page served as the native door serves it, over the native double in a phone-sized browser, once it has
   * said it drew. `stored` is in the page's storage before the page runs, as another mailbox's page would leave it.
   */
  async function drawn(
    config: ShellConfig,
    stored: [string, string][] = [],
    kept: KeptReading = { words: [], refused: [] },
    viewport = { width: 412, height: 915 },
    settings: PhoneSettingsReading = {},
    feeds?: Feeds,
    http?: HttpDoor,
    replies: Readonly<Record<string, object>> = {},
    unavailable: readonly string[] = [],
  ) {
    const built = await buildShell({ out, app: config.app });
    const outside: string[] = [];
    const server: Server = createServer((req, res) => {
      const path = new URL(req.url ?? "/", "http://door").pathname;
      const name = path.replace(/^\/shell\//, "");
      if (unavailable.some((language) => name.startsWith(`shell-${language}-`))) {
        res.writeHead(404).end();
        return;
      }
      if (path.startsWith("/shell/") && built.files[name]) {
        // The native doors' types (AssetDoor.kt, SchemeDoor.swift) for what the page is built of.
        const type = name.endsWith(".js") ? "text/javascript" : name.endsWith(".css") ? "text/css" : name.endsWith(".woff2") ? "font/woff2" : "text/html";
        res.writeHead(200, { "content-type": type, "content-security-policy": `${built.csp}; frame-ancestors 'none'` });
        res.end(readFileSync(join(out, name)));
        return;
      }
      outside.push(path);
      res.writeHead(403);
      res.end();
    }).listen(0, "127.0.0.1");
    await new Promise((r) => (server.listening ? r(null) : server.once("listening", r)));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const browser = await chromium.launch();
    const close = async () => {
      await browser.close();
      await new Promise((done) => server.close(done));
    };
    try {
      const context = await browser.newContext({ viewport, isMobile: true, hasTouch: true, timezoneId: settings.timezoneId });
      const page = await context.newPage();
      const left: string[] = [];
      page.on("request", (r) => { if (!r.url().startsWith(`${origin}/shell/`)) left.push(r.url()); });
      if (http) {
        await page.exposeFunction("__askNativeHttp", (ask: Parameters<HttpDoor["request"]>[0]) =>
          http.request(ask, new AbortController().signal),
        );
      }
      await page.addInitScript(nativeDouble, { config, kept, settings, feeds, nativeHttp: http !== undefined, replies });
      await page.addInitScript((rows) => { if (window === window.top) for (const [k, v] of rows) localStorage.setItem(k, v); }, stored);
      await page.goto(`${origin}/shell/index.html?epoch=e1`);
      await page.waitForFunction(() => (window as unknown as { __native: { asked: { kind: string }[] } }).__native.asked.some((a) => a.kind === "ready"));
      return { page, left, outside, close };
    } catch (fault) {
      await close();
      throw fault;
    }
  }

  it.each([
    ["en", /set up an AI model|administrator/i],
    ["de", /KI-Modell einzurichten|Administrator/i],
  ] as const)("offers no drafting and asks for no setup on a phone paired with a server without a model, in %s", async (language, guidance) => {
    const { page, close } = await drawn(
      { ...CONFIG, setting: "selfHosted", language, place: "#/compose" },
      [], undefined, { width: 390, height: 844 }, {}, undefined, undefined, {
        "http:GET /hello": {
          status: 200,
          headers: [["content-type", "application/json"]],
          body: { as: "text", text: JSON.stringify({ features: { ai: false } }) },
        },
      },
    );
    try {
      const composer = page.locator(".oh-composer");
      await browserExpect(composer.getByRole("textbox").first()).toBeVisible();
      await browserExpect(composer.getByRole("button", { name: /Draft from (your )?text|Entwurf aus|Aus Text entwerfen/i })).toHaveCount(0);
      await browserExpect(composer.getByText(guidance)).toHaveCount(0);
    } finally {
      await close();
    }
  }, 120_000);

  for (const [language, title, empty] of [
    ["en", "Action", "Nothing here"],
    ["de", "Aktion", "Nichts hier"],
  ] as const) {
    it(`names the dock and empty Action list in the built phone page in ${language}`, async () => {
      const settings = { on: true, screened: false, excluded: [], recent: [], aiEnabled: true };
      const reply = {
        status: 200,
        headers: [["content-type", "application/json"]],
        body: { as: "text", text: JSON.stringify(settings) },
      };
      const { page, close } = await drawn(
        { ...CONFIG, language, setting: "selfHosted", place: "#/action" },
        [], undefined, { width: 390, height: 844 }, {}, { snapshot: [] }, undefined,
        { "http:GET /account/screening?needsAction=1": reply, "http:PATCH /account/screening": reply },
      );
      try {
        const list = page.locator(".fr-list");
        await browserExpect(list.getByRole("heading", { name: title, exact: true })).toBeVisible();
        await browserExpect(list.locator(".oh-empty-label")).toHaveText(empty);
        await browserExpect(page.locator("nav").getByRole("button", { name: title, exact: true })).toBeVisible();
      } finally {
        await close();
      }
    }, 60_000);
  }

  it("follows the native appearance at startup and live while the media query stays light", async () => {
    const { page, close } = await drawn(
      { ...CONFIG, language: "en" }, [], undefined, { width: 390, height: 844 }, { appearance: "dark" },
    );
    try {
      await page.emulateMedia({ colorScheme: "light" });
      const root = page.locator("html");
      await browserExpect(root).toHaveAttribute("data-scheme", "dark");
      const send = (scheme: "light" | "dark") => page.evaluate((scheme) => {
        (window as unknown as { __native: { changeAppearance(scheme: "light" | "dark"): void } })
          .__native.changeAppearance(scheme);
      }, scheme);
      await send("light");
      await browserExpect(root).toHaveAttribute("data-scheme", "light");
      await send("dark");
      await browserExpect(root).toHaveAttribute("data-scheme", "dark");
      expect(await page.evaluate(() => matchMedia("(prefers-color-scheme: dark)").matches)).toBe(false);
      const proof = process.env.OHMAIL_APPEARANCE_PROOF;
      if (proof) {
        await page.screenshot({
          path: join(proof, "android-shell-appearance.png"),
          mask: [page.getByText(/[^\s]+@[^\s]+/)],
          animations: "disabled",
        });
      }
    } finally {
      await close();
    }
  }, 60_000);

  const mail = { accountId: CONFIG.accountId, subject: "A letter for this phone" };

  it("refuses an incomplete Action catalogue", () => {
    const dir = join(out, "incomplete");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "places.json"), JSON.stringify({ action: ["action"] }));
    for (const language of ["en", "de"]) {
      writeFileSync(join(dir, `action.${language}.json`), JSON.stringify({ action: { title: "" } }));
    }
    expect(() => pageCatalogue(dir, ["action"])).toThrow(/action.*title/);
    const complete = pageCatalogue(undefined, ["action"]);
    for (const language of ["en", "de"] as const) {
      for (const label of ["verb.notAction", "verb.toOhbox", "key.notAction", "key.toOhbox", "report.failed",
        "report.returned", "empty", "step.up", "step.down"]) {
        const pack = structuredClone(complete);
        const [group, name] = label.split(".");
        const { action } = pack[language] as { action: Record<string, unknown> };
        if (name) delete (action[group!] as Record<string, string>)[name];
        else delete action[group!];
        for (const lang of ["en", "de"] as const) {
          writeFileSync(join(dir, `action.${lang}.json`), JSON.stringify(pack[lang]));
        }
        expect.soft(() => pageCatalogue(dir, ["action"])).toThrow(`action.${label} in ${language}`);
      }
    }
  });

  for (const [language, title, done, undo, search, setting] of [
    ["en", "Action", "Done", "Undo", "Search", "managed"],
    ["de", "Aktion", "Erledigt", "Rückgängig", "Suchen", "selfHosted"],
  ] as const) {
    it(`draws Action and its answers in the built mail page in ${language}`, async () => {
      const folder = "ohmail/News";
      const feeds = { snapshot: [{ ...mail, folder, needsAction: { place: folder, reason: "Renew", deadline: null } }] };
      const answer = { on: true, screened: false, excluded: [], recent: [], aiEnabled: true,
        resolved: true, settledAt: new Date().toISOString(), returned: { ids: ["message-1"], places: [] } };
      const ok = { status: 200, headers: [["content-type", "application/json"]], body: { as: "text", text: JSON.stringify(answer) } };
      const { page, close } = await drawn({ ...CONFIG, setting, language, place: "#/action" }, [], undefined, undefined, {}, feeds, undefined, {
        "http:GET /account/screening?needsAction=1": ok, "http:PATCH /account/screening": ok,
      });
      try {
        await browserExpect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
        await letterRow(page, { name: /Fixture sender/ }).click();
        const more = language === "en" ? "More" : "Mehr";
        await page.getByRole("button", { name: more, exact: true }).last().click({ timeout: 4000 });
        await page.getByText(done, { exact: true }).last().click({ timeout: 4000 });
        await page.getByRole("button", { name: undo, exact: true }).click({ timeout: 4000 });
      } finally {
        await close();
      }
      const find = await drawn({ ...CONFIG, setting, language, place: "#/search" }, [], undefined, undefined, {}, feeds);
      try {
        const field = find.page.getByPlaceholder(search, { exact: true });
        await field.fill(mail.subject, { timeout: 4000 });
        await browserExpect(find.page.locator(".oh-row").filter({ hasText: mail.subject }).getByText(title, { exact: true })).toBeVisible();
      } finally {
        await find.close();
      }
    }, 60_000);
  }

  it("keeps a foreign From choice and letter out of the mounted mail page until the pairing is confirmed", async () => {
    const sent: string[] = [];
    let cleared = false;
    const session = {
      profile: { accountId: CONFIG.accountId },
      standalone: false,
      boundAccount: () => cleared ? CONFIG.accountId : null,
      leave: () => { cleared = false; },
      send: async (route: string) => {
        const path = route.split("?")[0]!;
        sent.push(path);
        const accountId = cleared ? CONFIG.accountId : "acct-2";
        if (path === "/mailboxes") {
          return Response.json({ items: [{
            accountId, id: "mailbox", status: "connected", address: cleared ? "Own From" : "Foreign From",
          }] });
        }
        if (path === "/sync/snapshot") {
          const date = new Date().toISOString();
          const subject = cleared ? mail.subject : "Foreign letter";
          return Response.json({ asOfSeq: 1, nextCursor: null, changes: [{
            type: "message", op: "create", id: "message", seq: 1, updatedAt: date,
            entity: {
              id: "message", mailboxId: "mailbox", accountId, date, updatedAt: date, folder: "INBOX", subject,
              snippet: "Preview", from: { name: "Fixture sender", address: ["sender", "example.invalid"].join("@") },
              to: [], cc: [], labels: [], unread: true,
            },
          }] });
        }
        if (path === "/sync") {
          return Response.json({ changes: { creates: [], updates: [], moves: [], deletes: [] }, cursor: "MQ", hasMore: false });
        }
        return Response.json({}, { status: 404 });
      },
    } as unknown as ShellSession;
    const http = new HttpDoor({ live: () => ({ session, scope: CONFIG.scope }), ready: () => true });
    const { page, close } = await drawn({ ...CONFIG, language: "en", place: "#/compose" }, [], undefined, undefined, {}, undefined, http);
    try {
      const subject = page.getByRole("textbox", { name: "Subject" });
      await browserExpect(subject).toBeVisible({ timeout: 5_000 });
      await page.waitForFunction(() => {
        const native = (window as unknown as { __native: { asked: { path?: string }[] } }).__native;
        return native.asked.some(({ path }) => path?.split("?")[0] === "/mailboxes");
      });
      await browserExpect(page.getByText("Foreign From", { exact: true })).toHaveCount(0);
      await page.evaluate(() => { window.location.hash = "#/ohbox"; });
      await browserExpect(page.getByRole("navigation", { name: "Places" })).toBeVisible();
      await browserExpect(page.getByText("Foreign letter", { exact: true })).toHaveCount(0);
      expect(sent).toEqual([]);

      cleared = true;
      await page.reload();
      await browserExpect(page.getByText("Own From", { exact: true })).toBeVisible({ timeout: 5_000 });
      await page.evaluate(() => { window.location.hash = "#/ohbox"; });
      await browserExpect(letterRow(page, { name: new RegExp(mail.subject) })).toBeVisible({ timeout: 5_000 });
      await browserExpect(page.getByText("Foreign letter", { exact: true })).toHaveCount(0);
    } finally {
      await close();
    }
  }, 120_000);

  it("lists Ohbox and Settings in the phone's navigation", async () => {
    const { page, close } = await drawn({ ...CONFIG, language: "en" });
    try {
      const dock = page.getByRole("navigation", { name: "Places" });
      await browserExpect(dock.getByRole("button", { name: "Ohbox", exact: true })).toBeVisible({ timeout: 4_000 });
      await dock.getByRole("button", { name: "More", exact: true }).click();
      await browserExpect(page.getByRole("dialog", { name: "More" }).getByRole("button", { name: "Settings", exact: true })).toBeVisible();
    } finally {
      await close();
    }
  }, 120_000);

  it("shows the signed-in profile above the mailbox count in the phone drawer", async () => {
    const email = ["sign-in", "example.invalid"].join("@");
    const items = ["Latest mailbox", "Work mailbox", "First mailbox"].map((displayName, index) => ({
      id: String(index),
      address: [String(index), "example.invalid"].join("@"),
      displayName,
      status: "active",
      createdAt: new Date(Date.UTC(2026, 10, 3 - index)).toISOString(),
    }));
    const json = (body: object) => ({
      status: 200,
      headers: [["content-type", "application/json"]],
      body: { as: "text", text: JSON.stringify(body) },
    });
    const { page, close } = await drawn({ ...CONFIG, language: "en" }, [], undefined, undefined, {}, {
      snapshot: [],
    }, undefined, {
      "http:GET /auth/session": json({ scope: "full", user: { accountId: CONFIG.accountId, email, displayName: "Morgan Rivera" } }),
      "http:GET /mailboxes": json({ items }),
      "http:GET /mailboxes?counts=1": json({ items }),
    });
    try {
      await page.getByRole("navigation", { name: "Places" }).getByRole("button", { name: "More", exact: true }).click();
      const account = page.getByRole("dialog", { name: "More" }).getByRole("button", { name: /Morgan Rivera · 3 mailboxes/ });
      await browserExpect(account).toBeVisible();
      await browserExpect(account.getByText("M", { exact: true })).toBeVisible();
    } finally {
      await close();
    }
  }, 120_000);

  it("recovers the phone drawer profile after temporary failures during healthy mail sync", async () => {
    const json = (status: number, body: object) => ({
      status,
      headers: [["content-type", "application/json"]],
      body: { as: "text", text: JSON.stringify(body) },
    });
    const busy = json(503, { error: { code: "not_ready" } });
    const ready = json(200, {
      scope: "full",
      user: { accountId: CONFIG.accountId, displayName: "Morgan Rivera", email: ["sign-in", "example.invalid"].join("@") },
    });
    const mailboxes = json(200, { items: [] });
    const { page, close } = await drawn({ ...CONFIG, language: "en" }, [], undefined, undefined, {}, {
      snapshot: [],
    }, undefined, {
      "http:GET /auth/session": [busy, busy, ready],
      "http:GET /mailboxes": mailboxes,
      "http:GET /mailboxes?counts=1": mailboxes,
    });
    try {
      const syncReads = () => page.evaluate(() => {
        const native = (window as unknown as { __native: { asked: { path?: string }[] } }).__native;
        return native.asked.filter(({ path }) => path?.split("?")[0] === "/sync").length;
      });
      await browserExpect.poll(syncReads).toBeGreaterThan(0);
      const before = await syncReads();
      await page.evaluate(() => {
        (window as unknown as { __native: { landSentCopy(): void } }).__native.landSentCopy();
      });
      await browserExpect.poll(syncReads, { timeout: 18_000 }).toBeGreaterThan(before);

      await page.getByRole("navigation", { name: "Places" }).getByRole("button", { name: "More", exact: true }).click();
      const account = page.getByRole("dialog", { name: "More" }).getByRole("button", { name: /Morgan Rivera · 0 mailboxes/ });
      await browserExpect(account).toBeVisible();
      await browserExpect(account.getByText("M", { exact: true })).toBeVisible();
    } finally {
      await close();
    }
  }, 120_000);

  it("warns only on the automatic restore when a person leaves and reopens the letter", async () => {
    const { page, close } = await drawn({
      ...CONFIG, language: "en", os: "ios", place: "#/ohbox/m/message-1", recovering: true,
    }, [], undefined, undefined, {}, { snapshot: [mail] });
    try {
      const warning = page.getByText("Couldn't load this letter. Try again.", { exact: true });
      await browserExpect(warning).toBeVisible();
      await page.evaluate(() => { window.location.hash = "#/ohbox"; });
      await browserExpect(warning).toHaveCount(0);
      await letterRow(page, { name: `Fixture sender: ${mail.subject}`, exact: true }).click();
      await browserExpect(page.getByText("The fixture letter body", { exact: true })).toBeVisible();
      await browserExpect(warning).toHaveCount(0);
    } finally { await close(); }
  }, 120_000);

  it("waits for a retry before rendering the restored letter after a WebKit exit", async () => {
    const { page, close } = await drawn({
      ...CONFIG, language: "en", os: "ios", place: "#/ohbox/m/message-1", recovering: true,
    }, [], undefined, undefined, {}, { snapshot: [mail] });
    try {
      const warning = page.getByText("Couldn't load this letter. Try again.", { exact: true });
      await browserExpect(warning).toBeVisible();
      const retry = page.locator(".oh-warnrow").filter({ has: warning })
        .getByRole("button", { name: "Try again", exact: true });
      await browserExpect(retry).toBeVisible();
      const body = page.getByText("The fixture letter body", { exact: true });
      await browserExpect(body).toHaveCount(0);
      await retry.click();
      await browserExpect(body).toBeVisible();
      await page.evaluate(() => { window.location.hash = "#/ohbox"; });
      await browserExpect(body).toHaveCount(0);
      await letterRow(page, { name: `Fixture sender: ${mail.subject}`, exact: true }).click();
      await browserExpect(body).toBeVisible();
      await browserExpect(warning).toHaveCount(0);
      await page.evaluate(() => {
        (window as unknown as { __native: { back(id: number): void } }).__native.back(1);
      });
      const row = letterRow(page, { name: new RegExp(mail.subject) });
      await browserExpect(row).toBeVisible();
      await row.click();
      await browserExpect(page).toHaveURL(/#\/ohbox\/m\/message-1$/);
      await browserExpect(warning).toHaveCount(0);
      await browserExpect(body).toBeVisible();
    } finally { await close(); }
  }, 120_000);

  it("shows the synced letters in the Ohbox and opens one with Reply", async () => {
    const { page, close } = await drawn({ ...CONFIG, language: "en", place: "#/ohbox" }, [], undefined, undefined, {}, {
      snapshot: [mail, { ...mail, subject: "Another letter for this phone" }],
    });
    try {
      const row = letterRow(page, { name: `Fixture sender: ${mail.subject}`, exact: true });
      await browserExpect(row).toBeVisible({ timeout: 4_000 });
      await browserExpect(letterRow(page, { name: /Another letter for this phone/ })).toBeVisible();
      await row.click();
      await browserExpect(page.getByText("The fixture letter body", { exact: true })).toBeVisible();
      const actions = page.getByRole("toolbar", { name: "Actions", exact: true });
      await browserExpect(actions.getByRole("button", { name: "Reply", exact: true })).toBeVisible();
    } finally {
      await close();
    }
  }, 120_000);

  it("closes an inline News reply on native Back and keeps its draft", async () => {
    const other = "Another newsletter";
    const { page, close } = await drawn(
      { ...CONFIG, language: "en", place: "#/reads" }, [], undefined,
      { width: 390, height: 844 }, {}, { snapshot: [
        { ...mail, folder: "ohmail/News" },
        { ...mail, folder: "ohmail/News", subject: other },
      ] },
    );
    try {
      const feed = page.getByRole("region", { name: "News stream", exact: true });
      const card = feed.locator('[data-stream-window-item="message-1"]');
      await browserExpect(card.getByRole("heading", { name: mail.subject, exact: true })).toBeVisible();
      const reply = card.getByRole("button", { name: "Reply", exact: true });
      const editor = card.getByRole("textbox", { name: "Reply body" });
      const back = async (id: number) => {
        const answers = await page.evaluate(async (askId) => {
          const native = (window as unknown as {
            __native: { back(id: number): void; asked: { kind: string; askId?: number; took?: unknown }[] };
          }).__native;
          const answers = () => native.asked.filter((ask) => ask.kind === "answer" && ask.askId === askId);
          native.back(askId);
          const end = performance.now() + 2000;
          while (!answers().some((ask) => ask.took === true || ask.took === "discard") && performance.now() < end) {
            await new Promise((resolve) => setTimeout(resolve, 20));
          }
          return answers().map((ask) => ask.took);
        }, id);
        expect(answers).toEqual([true]);
        await browserExpect(editor).toHaveCount(0);
        await browserExpect(page).toHaveURL(/#\/reads$/);
      };

      await reply.tap();
      await browserExpect(editor).toBeVisible();
      await back(1);

      const draft = "Thanks for the latest issue.";
      await reply.tap();
      await editor.fill(draft);
      await back(2);
      await reply.tap();
      await browserExpect(editor).toHaveText(draft);
      await back(3);

      await feed.getByRole("heading", { name: other, exact: true }).tap();
      const reader = page.getByRole("dialog", { name: "Reading" });
      await browserExpect(reader.getByRole("heading", { name: other, exact: true })).toBeVisible();
      await reader.getByRole("button", { name: "Reply", exact: true }).tap();
      await browserExpect(reader.getByRole("textbox", { name: "Reply body" })).toBeVisible();
      await back(4);
      await browserExpect(reader).toHaveCount(0);
    } finally {
      await close();
    }
  }, 120_000);

  it("offers retained attachment previews only for formats the phone shell renders", async () => {
    const part = (id: string, filename: string, contentType: string) => ({
      id, filename, contentType, sizeBytes: 20, inline: false, messageId: "message-1",
    });
    const json = (body: object) => ({
      status: 200, headers: [["content-type", "application/json"]],
      body: { as: "text", text: JSON.stringify(body) },
    });
    const { page, close } = await drawn(
      { ...CONFIG, language: "en", place: "#/ohbox" }, [], undefined,
      { width: 390, height: 844 }, {}, { snapshot: [mail] }, undefined, {
        "http:GET /hello": json({ product: "ohmail", features: { forwardParts: true } }),
        "http:GET /messages/message-1/attachments": json({
          items: [part("part-note", "Field notes.txt", "text/plain"), part("part-pdf", "Field map.pdf", "application/pdf")],
        }),
        // The file is held natively; its bytes come to this page for the look the composer draws here.
        "file.prepare:": { hold: "f1", size: 20 },
        "file.read:": { b64: btoa("Exact original note.") },
      },
    );
    try {
      await letterRow(page, { name: /A letter for this phone/ }).click();
      await browserExpect(page.getByRole("button", { name: "Download Field map.pdf", exact: true }).first()).toBeVisible();
      await page.getByRole("button", { name: "Forward", exact: true }).click();
      const composer = page.locator(".oh-composer").filter({ hasText: "Field map.pdf" });
      const tile = composer.locator(".oh-file").filter({ hasText: "Field map.pdf" });
      await browserExpect(tile.getByText("Field map.pdf", { exact: true })).toBeVisible();
      await composer.getByRole("button", { name: "Preview Field notes.txt", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "Attachment preview" });
      await browserExpect(dialog.getByText("Exact original note.", { exact: true })).toBeVisible();
      await dialog.getByRole("button", { name: "Close", exact: true }).click();
      await browserExpect(tile.getByRole("button", { name: "Preview Field map.pdf", exact: true })).toHaveCount(0);
      await tile.getByRole("button", { name: "Remove Field map.pdf", exact: true }).focus();
      // the context-menu key chord, spelled out so it is not read as an internal id
      const contextMenuKey = ["Shift+F", 10].join("");
      await page.keyboard.press(contextMenuKey);
      const menu = page.getByRole("menu", { name: "Field map.pdf" });
      await browserExpect(menu.getByRole("menuitem", { name: "Remove Field map.pdf", exact: true })).toBeVisible();
      await browserExpect(menu.getByRole("menuitem", { name: "Preview Field map.pdf", exact: true })).toHaveCount(0);
    } finally {
      await close();
    }
  }, 120_000);

  it("forwards the phone's selection in one composer with removable message attachments", async () => {
    const second = { ...mail, subject: "Another letter for this phone" };
    const { page, close } = await drawn({ ...CONFIG, language: "en", place: "#/ohbox" }, [], undefined, undefined, {}, {
      snapshot: [mail, second],
    });
    try {
      for (const subject of [mail.subject, second.subject]) {
        const row = letterRow(page, { name: `Fixture sender: ${subject}`, exact: true });
        await browserExpect(row).toBeVisible();
        await page.locator(".oh-row-slot").filter({ has: row }).getByRole("button", { name: "Select the message" }).click();
      }
      await page.getByRole("button", { name: "Forward", exact: true }).click();
      await browserExpect(page.getByRole("textbox", { name: "Subject" })).toHaveValue("Fwd: 2 messages");
      const first = page.getByRole("button", { name: `Remove Fixture sender — ${mail.subject}.eml`, exact: true });
      const other = page.getByRole("button", { name: `Remove Fixture sender — ${second.subject}.eml`, exact: true });
      await browserExpect(first).toBeVisible();
      await browserExpect(other).toBeVisible();
      await first.click();
      await browserExpect(first).toHaveCount(0);
      await browserExpect(other).toBeVisible();
    } finally {
      await close();
    }
  }, 120_000);

  it.each(["restores the remaining original after a reload", "shows the subjects at phone width", "omits picture quality for message attachments"])(
    "%s when forwarding a selection",
    async (check) => {
      const sender = "Workshop correspondence and programme office";
      const letters = ["Morning plans", "Afternoon plans"].map((subject) => ({ ...mail, sender, subject }));
      const { page, close } = await drawn({ ...CONFIG, language: "en", place: "#/ohbox" }, [], undefined,
        { width: 390, height: 844 }, { rememberKeptWords: true }, { snapshot: letters });
      try {
        for (const { subject } of letters) {
          const row = letterRow(page, { name: new RegExp(subject) });
          await browserExpect(row).toBeVisible();
          await page.locator(".oh-row-slot").filter({ has: row }).getByRole("button", { name: "Select the message" }).click();
        }
        await page.getByRole("button", { name: "Forward", exact: true }).click();
        const chips = page.locator(".oh-files .oh-file");
        await browserExpect(chips).toHaveCount(2);
        if (check === "restores the remaining original after a reload") {
          await chips.filter({ hasText: letters[0]!.subject }).getByRole("button", { name: /^Remove/ }).click();
          await browserExpect(chips).toHaveCount(1);
          await page.reload();
          await browserExpect(page.getByRole("navigation", { name: "Places" })).toBeVisible();
          await page.evaluate(() => { window.location.hash = "#/compose"; });
          await browserExpect(page.getByRole("textbox", { name: "Subject" })).toHaveValue("Fwd: 2 messages");
          await browserExpect(chips).toHaveCount(1);
          await browserExpect(chips.first().getByRole("button", { name: /Preview.*Afternoon plans/ })).toBeVisible();
        } else if (check === "shows the subjects at phone width") {
          for (const { subject } of letters) {
            const title = chips.getByText(subject, { exact: true });
            await browserExpect(title).toBeVisible();
            expect(await title.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
          }
        } else {
          await browserExpect(page.getByRole("button", { name: "Picture quality" })).toHaveCount(0);
        }
      } finally {
        await close();
      }
    }, 120_000,
  );

  it("waits for the Sent copy and then forwards the whole selected conversation", async () => {
    const original = { ...mail, subject: "Workshop plans", threadId: "workshop" };
    const sent = { ...original, subject: "Re: Workshop plans", sender: "Workshop coordinator", sent: true,
      messageIdHeader: ["reply", "example.invalid"].join("@") };
    const pendingId = "message-2";
    const { page, close } = await drawn({ ...CONFIG, language: "en", place: "#/ohbox" }, [], undefined,
      { width: 390, height: 844 }, {}, {
        snapshot: [original, { ...sent, local: true, messageIdHeader: `<${sent.messageIdHeader}>` }],
        sentCopy: { pendingId, landed: sent },
      });
    const forward = page.getByRole("button", { name: "Forward", exact: true });
    const subject = page.getByRole("textbox", { name: "Subject", exact: true });
    const paths = () => page.evaluate(() => {
      const native = (window as unknown as { __native: { asked: { path?: string }[] } }).__native;
      return native.asked.flatMap(({ path }) => path ? [path.split("?")[0]] : []);
    });
    try {
      const row = letterRow(page, { name: /Workshop plans/ });
      await browserExpect(row).toBeVisible();
      await page.locator(".oh-row-slot").filter({ has: row }).getByRole("button", { name: "Select the message" }).click();
      await forward.click();
      await browserExpect(page.getByText(/^Waiting for the mailbox copy\.?$/)).toBeVisible();
      await browserExpect(subject).toHaveCount(0);
      expect((await paths()).filter((path) => path.endsWith("/live-body"))).toEqual([]);

      const syncs = (await paths()).filter((path) => path === "/sync").length;
      await page.evaluate(() => (window as unknown as { __native: { landSentCopy(): void } }).__native.landSentCopy());
      await browserExpect.poll(async () => (await paths()).filter((path) => path === "/sync").length, { timeout: 15_000 }).toBeGreaterThan(syncs);
      await forward.click();
      await browserExpect(subject).toHaveValue("Fwd: 2 messages");
      await browserExpect(page.getByRole("button", { name: /Remove.*Re: Workshop plans\.eml/ })).toBeVisible();
      expect((await paths()).filter((path) => path.endsWith("/live-body"))).toEqual([
        "/messages/message-1/live-body", "/messages/message-8/live-body",
      ]);
    } finally {
      await close();
    }
  }, 120_000);

  it("opens the Ohbox at an unknown place address without drawing another account's letter", async () => {
    const foreign = { accountId: "acct-2", subject: "A letter for the other phone" };
    const { page, close } = await drawn({ ...CONFIG, language: "en", place: "#/not-a-place" }, [], undefined, undefined, {}, {
      snapshot: [mail], updates: [foreign],
    });
    try {
      await page.waitForFunction(() => {
        const native = (window as unknown as { __native: { asked: { path?: string }[] } }).__native;
        return native.asked.some(({ path }) => path?.startsWith("/sync?"));
      }, undefined, { timeout: 4_000 });
      await browserExpect(letterRow(page, { name: new RegExp(mail.subject) })).toBeVisible({ timeout: 4_000 });
      await browserExpect(page.getByText(foreign.subject, { exact: true })).toHaveCount(0);
    } finally {
      await close();
    }
  }, 120_000);

  it("shows offline in the calendar-only preview until online",async()=>{
    preview.enabled=true;
    try {
      const {page,close}=await drawn({...CONFIG,app:"ohcal",language:"en"});
      try {
        await browserExpect(page.getByRole("navigation",{name:"Calendar"})).toBeVisible();
        const network=(online:boolean)=>page.evaluate(value=>(window as unknown as {__native:{network:(online:boolean)=>void}}).__native.network(value),online);
        await network(false);
        await browserExpect(page.getByText(/offline/i).first()).toBeVisible();
        await network(true);
        await browserExpect(page.getByText(/offline/i)).toHaveCount(0);
      }finally{await close();}
    }finally{preview.enabled=false;}
  },120_000);

  it("keeps the calendar app's page on its own frame", async () => {
    const { page, close } = await drawn({ ...CONFIG, app: "ohcal", language: "en" });
    try {
      const dock = page.getByRole("navigation", { name: "Calendar" });
      await browserExpect(dock).toBeVisible();
      await browserExpect(dock.getByRole("button", { name: "Ohbox", exact: true })).toHaveCount(0);
      await browserExpect(page.getByRole("button", { name: "Settings", exact: true })).toHaveCount(0);
      await browserExpect(page.locator("html")).toHaveAttribute("data-product", "cal");
      await browserExpect(page.locator("html")).toHaveAttribute("data-face", "paper");
      await browserExpect(page.locator("html")).toHaveAttribute("data-accent", "cobalt");
      await browserExpect(dock.getByRole("button", { name: "Agenda", exact: true })).toBeVisible();
      for (const name of ["Agenda", "Day", "Month"]) {
        const word = dock.getByRole("button", { name, exact: true }).getByText(name, { exact: true });
        await browserExpect.poll(() => word.evaluate((label) => label.scrollWidth - label.clientWidth)).toBeLessThanOrEqual(1);
      }
      await dock.getByRole("button", { name: "More", exact: true }).click();
      await page.getByRole("dialog", { name: "More", exact: true })
        .getByRole("button", { name: "Settings", exact: true }).click();
      await page.getByRole("button", { name: "General", exact: true }).click();
      await browserExpect(page.getByText("Appearance", { exact: true })).toBeVisible();
      await browserExpect(page.getByText("Messages", { exact: true })).toHaveCount(0);
    } finally {
      await close();
    }
  }, 120_000);

  it.each([
    ["en", "This server does not support calendar sync for ohcal."],
    ["de", "Dieser Server unterstützt die Kalendersynchronisierung für ohcal nicht."],
  ] as const)("shows the unavailable state in %s without reading the mail feed", async (language, words) => {
    const sent: string[] = [];
    const session = {
      profile: { accountId: CONFIG.accountId }, standalone: false, boundAccount: () => CONFIG.accountId,
      async send(route: string) {
        const path = route.split("?")[0]!;
        sent.push(path);
        return new Response("<html></html>", { headers: { "content-type": "text/html" } });
      },
    } as unknown as ShellSession;
    const http = new HttpDoor({ live: () => ({ session, scope: CONFIG.scope }), ready: () => true, calendarOnly: true });
    const { page, close } = await drawn({ ...CONFIG, app: "ohcal", language }, [], undefined, undefined, {}, undefined, http);
    try {
      await browserExpect(page.getByRole("status").filter({ hasText: words })).toBeVisible();
      expect(sent).toContain("/calendar/sync/snapshot");
      expect(sent).not.toContain("/sync/snapshot");
      expect(sent).not.toContain("/mailboxes");
    } finally {
      await close();
    }
  }, 120_000);

  it("opens the preferred calendar view even when restoring a mail address", async () => {
    const { page, close } = await drawn({ ...CONFIG, app: "ohcal", language: "en", place: "#/ohbox" },
      [[`ohmail.calendar.display.${CONFIG.scope}`, JSON.stringify({ opensIn: "day" })]]);
    try {
      const dock = page.getByRole("navigation", { name: "Calendar" });
      await browserExpect(dock.getByRole("button", { name: "Day", exact: true })).toHaveAttribute("aria-current", "page");
      await browserExpect(page.getByRole("button", { name: "Ohbox", exact: true })).toHaveCount(0);
      await browserExpect(page).toHaveURL(/#\/cal\/day/);
    } finally { await close(); }
  }, 120_000);

  it.each([true, false])("handles Connect a calendar with unconfigured settings %s", async (unconfigured) => {
    const off = {
      enabledAt: null, ...(unconfigured ? { unconfigured } : {}),
      weekNumbers: false, secondZone: null, dayFromMinute: null, dayToMinute: null, newEventsCalendarId: null,
    };
    const { page, close } = await drawn({ ...CONFIG, app: "ohcal", language: "en" },
      [], undefined, undefined, {}, undefined, undefined, {
        "http:GET /calendar/settings": httpAnswer(off),
        "http:PATCH /calendar/settings": { ...httpAnswer({ error: { code: "validation_failed" } }), status: 400 },
      });
    try {
      const connect = page.getByRole("button", { name: "Connect a calendar", exact: true });
      await connect.click();
      if (unconfigured) {
        await askedFor(page, "http", "PATCH /calendar/settings");
        await browserExpect(page.getByRole("status").filter({ hasText: /^Not saved$/ })).toBeVisible();
        await browserExpect(page).toHaveURL(/#\/cal\/agenda$/);
        await browserExpect(connect).toBeVisible();
      } else {
        await browserExpect(page).toHaveURL(/#\/cal\/calendars\/calaccounts$/);
        await browserExpect(page.getByRole("switch", { name: "Use ohcal" })).not.toBeChecked();
        expect(await page.evaluate(() => {
          const { asked } = (window as unknown as { __native: { asked: { method?: string; path?: string }[] } }).__native;
          return asked.some(({ method, path }) => method === "PATCH" && path === "/calendar/settings");
        })).toBe(false);
      }
    } finally { await close(); }
  }, 120_000);

  it("connects through the paired server and opens a usable calendar on iOS", async () => {
    const now = new Date();
    const day = now.toISOString().slice(0, 10);
    const timestamp = now.toISOString();
    const title = "Fixture planning session";
    const earlierDate = now.getUTCDate() === 12 ? 13 : 12;
    const earlierDay = `${day.slice(0, 8)}${earlierDate}`;
    let enabledAt: string | null = null;
    let connectionId = "";
    const settings = () => ({
      enabledAt, ...(enabledAt === null ? { unconfigured: true } : {}),
      weekNumbers: false, secondZone: null, dayFromMinute: null, dayToMinute: null, newEventsCalendarId: null,
    });
    const connection = () => ({
      id: connectionId, provider: "caldav", label: "Fixture account", status: "active",
      errorCode: null, grantMailboxId: null, serverHost: null, consentedAt: timestamp,
      lastSyncedAt: timestamp, createdAt: timestamp, updatedAt: timestamp,
    });
    const calendar = {
      id: "fixture-cal", connectionId: "", name: "Fixture calendar", color: null, access: "owner",
      shown: true, timeZone: null, window: null, defaultAlarms: [], lastSyncedAt: timestamp,
      errorCode: null, updatedAt: timestamp,
    };
    const event = {
      id: "fixture-event", calendarId: calendar.id, uid: "fixture-event", recurrenceId: "", thisAndFuture: false,
      sequence: 0, status: "confirmed", title, notes: null, place: null, callLink: null,
      start: { kind: "date", value: day.replaceAll("-", "") }, end: null,
      duration: null, startsAt: dayStart(day), endsAt: dayEnd(day),
      occurrenceAt: null, repeat: null, busy: false, private: false, organizer: null, myAnswer: null,
      heldBack: false, invitees: [], alarms: [], cut: false, writes: [], updatedAt: timestamp,
    };
    const earlier = {
      ...event, id: "fixture-earlier", uid: "fixture-earlier", title: "Earlier appointment",
      start: { kind: "date", value: earlierDay.replaceAll("-", "") },
      startsAt: dayStart(earlierDay), endsAt: dayEnd(earlierDay),
    };
    const session = {
      profile: { accountId: CONFIG.accountId }, standalone: false, boundAccount: () => CONFIG.accountId,
      async send(route: string, init: RequestInit) {
        const path = route.split("?")[0];
        const method = init.method;
        if (path === "/calendar/settings") {
          if (method === "PATCH" && JSON.parse(String(init.body)).enabled === true) enabledAt = timestamp;
          return Response.json(settings());
        }
        if (path === "/calendar/setup") {
          return Response.json({ ways: enabledAt ? [SIGN_IN_WAY, "caldav"] : [], connections: connectionId ? [connection()] : [] });
        }
        if (path === "/calendar/connections" && method === "POST") {
          connectionId = JSON.parse(String(init.body)).connectionId;
          calendar.connectionId = connectionId;
          return Response.json(connection(), { status: 201 });
        }
        const rows = [
          ["settings", { id: "settings", calendarEnabledAt: enabledAt }],
          ...(connectionId ? [
            ["calendar_connection", connection()], ["calendar", calendar],
            ["calendar_event", event], ["calendar_event", earlier],
          ] : []),
        ].map(([type, entity], i) => ({
          type, entity, id: (entity as { id: string }).id, seq: i + (enabledAt ? 2 : 1), op: "update", updatedAt: timestamp,
        }));
        const asOfSeq = rows.at(-1)!.seq;
        if (path === "/calendar/sync/snapshot") {
          return Response.json({
            asOfSeq, changes: rows.map((row) => ({ ...row, op: "create", seq: asOfSeq })), nextCursor: null,
            ...(enabledAt ? { calendarWindow: { daysBack: 366, daysAhead: 731, maxRows: 10_000 } } : {}),
          });
        }
        if (path === "/calendar/sync") {
          const cursor = Buffer.from(String(asOfSeq)).toString("base64url");
          return Response.json({ changes: { creates: [], updates: rows, deletes: [], moves: [] }, cursor, hasMore: false });
        }
        return Response.json({}, { status: 404 });
      },
    } as unknown as ShellSession;
    const http = new HttpDoor({ live: () => ({ session, scope: CONFIG.scope }), ready: () => true });
    const { page, close } = await drawn({ ...CONFIG, app: "ohcal", os: "ios", language: "en" }, [], undefined,
      undefined, { withoutRandomUUID: true, timezoneId: "UTC" }, undefined, http);
    try {
      await page.getByRole("button", { name: "Connect a calendar", exact: true }).click({ timeout: 4_000 });
      await browserExpect(page.getByRole("button", { name: WAY_WORDS[SIGN_IN_WAY], exact: true })).toBeVisible({ timeout: 4_000 });
      await page.getByRole("button", { name: "Another CalDAV server", exact: true }).click();
      await page.getByLabel("The server’s address").fill(new URL("https:" + "//cal.example.invalid").href);
      await page.getByLabel("User name").fill("fixture");
      await page.getByLabel("Password", { exact: true }).fill("fixture calendar sign-in");
      await page.getByRole("button", { name: "Connect", exact: true }).click();
      await browserExpect(page.getByRole("group", { name: "Calendars" })).toBeVisible({ timeout: 8_000 });
      await page.getByRole("button", { name: "Continue", exact: true }).click();
      await page.getByRole("button", { name: "Continue", exact: true }).click();
      await page.getByRole("button", { name: "Open the calendar", exact: true }).click();
      const titleText = page.getByText(title, { exact: true }).first();
      await browserExpect(titleText).toBeVisible({ timeout: 8_000 });
      const weight = await titleText.evaluate((label) => getComputedStyle(label).fontWeight);
      const marked = (date: import("@playwright/test").Locator) => date.evaluate((date) => {
        const marker = getComputedStyle(date, "::after");
        return marker.content !== "none" && marker.content !== "normal" && marker.display !== "none";
      });
      const agendaDate = `${day.slice(0, 8)}15`;
      await page.evaluate((date) => { location.hash = `#/cal/agenda/${date}`; }, agendaDate);
      await browserExpect(page).toHaveURL(new RegExp(`/agenda/${agendaDate}$`));
      const calendarDates = page.getByRole("grid");
      const dateButton = (date: number) => calendarDates.getByRole("button", { name: new RegExp(`\\b${date}\\b`) });
      const dot = await marked(dateButton(earlierDate));
      const emptyDot = await marked(dateButton(now.getUTCDate() === 16 ? 17 : 16));
      const dock = page.getByRole("navigation", { name: "Calendar" });
      // The hour beside the time of now gives its place to that time: two hours far from it are read.
      const [first, second] = now.getUTCHours() < 10 ? ["13:00", "14:00"] : ["07:00", "08:00"];
      const hourPitch = async () => {
        const axis = page.getByText(first!, { exact: true }).first();
        const next = page.getByText(second!, { exact: true }).first();
        const top = (label: typeof axis) => label.evaluate((element) => element.getBoundingClientRect().top);
        return Math.round(await top(next) - await top(axis));
      };
      await dock.getByRole("button", { name: "Day", exact: true }).click();
      await browserExpect(page).toHaveURL(/#\/cal\/day/);
      const dayPitch = await hourPitch();
      const visibleDayHeight = await page.getByText(second!, { exact: true }).first().evaluate((label) => {
        let container = label.parentElement;
        while (container && getComputedStyle(container).overflowY !== "auto") container = container.parentElement;
        return container?.clientHeight ?? Infinity;
      });
      // A phone offers no Week press — its week is the day it picked, no choice of its own —
      // so the week view is reached by its address, as the agenda date above was.
      await page.evaluate(() => { location.hash = "#/cal/week"; });
      await browserExpect(page).toHaveURL(/#\/cal\/week/);
      const weekPitch = await hourPitch();
      expect({ weight, dot, emptyDot, dayPitch, weekPitch }).toEqual({
        weight: "600", dot: true, emptyDot: false, dayPitch: 56, weekPitch: 56,
      });
      expect(visibleDayHeight).toBeLessThan(16 * dayPitch);
      expect(connectionId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    } finally { await close(); }
  }, 120_000);

  it.each([
    { width: 360, enabledAt: "2026-12-01T00:00:00Z", offered: true },
    { width: 390, enabledAt: null, offered: false },
    { width: 412, enabledAt: undefined, offered: false },
  ])("offers Calendar in the Mail header only where available at $width", async ({ width, enabledAt, offered }) => {
    const { page, close } = await drawn(
      { ...CONFIG, setting: "selfHosted", language: "en", place: "#/ohbox" },
      [], undefined, { width, height: 844 }, {}, undefined, undefined, {
        "http:GET /hello": httpAnswer({ features: { calendar: enabledAt !== undefined } }),
        "http:GET /calendar/settings": httpAnswer({ enabledAt, unconfigured: enabledAt === undefined }),
        "switch.open:": { went: "opened" },
      });
    try {
      const header = page.locator("header").filter({ has: page.getByRole("heading", { name: "Ohbox", exact: true }) });
      await browserExpect(header).toBeVisible();
      const button = header.getByRole("button", { name: "Calendar", exact: true });
      if (!offered) {
        if (enabledAt === null) await askedFor(page, "http", "GET /calendar/settings");
        await browserExpect(button).toHaveCount(0);
        return;
      }
      await button.click({ timeout: 3000 });
      const asked = await page.evaluate(() => (window as unknown as { __native: { asked: object[] } }).__native.asked);
      expect(asked).toContainEqual(expect.objectContaining({ kind: "switch.open", to: { to: "last" } }));
      await browserExpect(page).toHaveURL(/#\/ohbox/);
    } finally { await close(); }
  }, 120_000);

  it("offers ohcal for first setup when it is absent from the phone", async () => {
    const { page, close } = await drawn({ ...CONFIG, other: "absent", language: "en", place: "#/ohbox" },
      [], undefined, { width: 390, height: 844 }, {}, undefined, undefined, {
        "http:GET /hello": httpAnswer({ features: { calendar: true } }),
        "http:GET /calendar/settings": httpAnswer({ enabledAt: null, unconfigured: true }),
      });
    try {
      await page.getByRole("button", { name: "Calendar", exact: true }).click({ timeout: 3000 });
      await browserExpect(page.getByRole("dialog", { name: "Open ohcal" })).toBeVisible();
    } finally { await close(); }
  }, 120_000);

  it("hands the Calendar header's Mail button to the companion app", async () => {
    const { page, close } = await drawn({ ...CONFIG, app: "ohcal", os: "ios", other: "unknown", language: "en" },
      [], undefined, undefined, {}, undefined, undefined, { "switch.open:": { went: "opened" } });
    try {
      await page.getByRole("button", { name: "Mail", exact: true }).click();
      const asked = await page.evaluate(() => (window as unknown as { __native: { asked: { kind: string; to?: unknown }[] } }).__native.asked);
      expect(asked.filter(({ kind }) => kind.startsWith("switch."))).toEqual([
        expect.objectContaining({ kind: "switch.open", to: { to: "last" } }),
      ]);
      await browserExpect(page).toHaveURL(/#\/cal\/agenda/);
    } finally { await close(); }
  }, 120_000);

  it("keeps phone calendar titles private by default and lets the account opt in for widgets", async () => {
    const { page, close } = await drawn({
      ...CONFIG, app: "ohcal", language: "en", place: "#/cal/calendars/notifications", notifications: "granted",
    });
    try {
      await browserExpect(page.getByRole("switch", { name: "An alert", exact: true })).toBeVisible();
      await browserExpect(page.getByRole("switch", { name: "Show titles in notifications", exact: true })).toHaveCount(0);
      const titles = page.getByRole("switch", { name: "Show titles on widgets", exact: true });
      await browserExpect(titles).toHaveAttribute("aria-checked", "false");
      await browserExpect(page.getByText("Reminders always keep event details private.", { exact: true })).toBeVisible();
      await titles.click();
      await page.reload();
      await browserExpect(titles).toHaveAttribute("aria-checked", "true");
      await titles.click();
      await browserExpect(titles).toHaveAttribute("aria-checked", "false");
    } finally { await close(); }
  }, 120_000);

  it("keeps device Calendar view choices when moving between Settings pages", async () => {
    const { page, close } = await drawn({ ...CONFIG, app: "ohcal", language: "en", place: "#/cal/calendars/calview" });
    try {
      const opener = (view: string) => page.getByRole("button", { name: `${view} · Opens in`, exact: true });
      await opener("Agenda").click({ timeout: 1400 });
      await page.getByRole("menu").getByText("Month", { exact: true }).click();
      await browserExpect(opener("Month")).toContainText("Month");
      const weekends = page.getByRole("switch", { name: "Weekends", exact: true });
      await weekends.click();
      await browserExpect(weekends).toHaveAttribute("aria-checked", "false");
      await page.evaluate(() => { location.hash = "#/cal/calendars"; });
      await page.evaluate(() => { location.hash = "#/cal/calendars/calview"; });
      await browserExpect(opener("Month")).toContainText("Month");
      await browserExpect(weekends).toHaveAttribute("aria-checked", "false");
    } finally { await close(); }
  }, 120_000);

  it("keeps calendar mail offer choices on this phone", async () => {
    const { page, close } = await drawn({ ...CONFIG, app: "ohcal", language: "en", place: "#/cal/calendars/calmail" },
      [], undefined, undefined, {}, undefined, undefined, { "http:GET /mailboxes": httpAnswer({ items: [
        { id: "fixture-mailbox", address: ["mailbox", "example.invalid"].join("@"), status: "connected" },
      ] }) });
    try {
      const calendar = page.getByRole("switch", { name: "Calendar invitations", exact: true });
      await browserExpect(calendar).toBeChecked({ timeout: 1300 });
      await calendar.click();
      await browserExpect(calendar).not.toBeChecked();
      await page.reload();
      await browserExpect(calendar).not.toBeChecked();
      await browserExpect(page.getByRole("switch", { name: "Dates the sender marked in the mail", exact: true })).toBeChecked();
    } finally { await close(); }
  }, 120_000);

  it("turns off Calendar reminders on this device without changing the alert choice", async () => {
    const { page, close } = await drawn({
      ...CONFIG, app: "ohcal", language: "en", place: "#/cal/calendars/notifications", notifications: "granted",
    });
    try {
      const master = page.getByRole("switch", { name: "On this device", exact: true });
      const alert = page.getByRole("switch", { name: "An alert", exact: true });
      await browserExpect(master).toBeChecked({ timeout: 1400 });
      await master.click();
      await browserExpect(master).not.toBeChecked();
      await browserExpect(alert).toBeDisabled();
      await master.click();
      await browserExpect(alert).toBeEnabled();
    } finally { await close(); }
  }, 120_000);

  it("changes Calendar week numbers using the existing settings call", async () => {
    const calendar = { enabledAt: "2026-11-12T08:00:00Z", weekNumbers: false, secondZone: null,
      dayFromMinute: null, dayToMinute: null, newEventsCalendarId: null };
    const { page, close } = await drawn({ ...CONFIG, app: "ohcal", language: "en", place: "#/cal/calendars/calview" },
      [], undefined, undefined, {}, undefined, undefined, {
        "http:GET /calendar/settings": httpAnswer(calendar),
        "http:PATCH /calendar/settings": httpAnswer({ ...calendar, weekNumbers: true }),
      });
    try {
      const numbers = page.getByRole("switch", { name: "Week numbers", exact: true });
      await browserExpect(numbers).toBeVisible({ timeout: 1300 });
      await numbers.click();
      await askedFor(page, "http", "PATCH /calendar/settings");
      await browserExpect(numbers).toHaveAttribute("aria-checked", "true");
    } finally { await close(); }
  }, 120_000);

  it("keeps Calendar Accounts open when turning off ohcal on the phone", async () => {
    const calendar = { enabledAt: "2026-11-12T08:00:00Z", weekNumbers: false, secondZone: null,
      dayFromMinute: null, dayToMinute: null, newEventsCalendarId: null };
    const { page, close } = await drawn({ ...CONFIG, app: "ohcal", language: "en", place: "#/cal/calendars/calaccounts" },
      [], undefined, undefined, {}, undefined, undefined, {
        "http:GET /calendar/settings": httpAnswer(calendar),
        "http:PATCH /calendar/settings": httpAnswer({ ...calendar, enabledAt: null }),
      });
    try {
      const enabled = page.getByRole("switch", { name: "Use ohcal", exact: true });
      await browserExpect(enabled).toBeChecked({ timeout: 1400 });
      await enabled.click();
      await askedFor(page, "http", "PATCH /calendar/settings");
      await browserExpect(enabled).not.toBeChecked({ timeout: 1400 });
      await browserExpect(enabled).toBeEnabled();
    } finally { await close(); }
  }, 120_000);

  it("opens the account Settings sections on a paired phone", async () => {
    const { page, close } = await drawn({ ...CONFIG, language: "en", place: "#/settings" });
    try {
      for (const name of ["Account", "Devices", "AI", "Away responder", "Subscription", "Storage", "Invites", "Security"]) {
        await browserExpect(page.getByRole("button", { name, exact: true })).toBeAttached({ timeout: 600 });
      }
    } finally {
      await close();
    }
  }, 120_000);

  const httpAnswer = (value: object) => ({
    status: 200, headers: [["content-type", "application/json"]],
    body: { as: "text", text: JSON.stringify(value) },
  });
  it("resumes unfinished mailbox setup with the bridge query still in the phone page", async () => {
    const { page, close } = await drawn(
      { ...CONFIG, language: "en" }, [], undefined, undefined, {}, { snapshot: [] }, undefined, {
        "http:GET /mailboxes": httpAnswer({ items: [] }),
        "http:GET /mailboxes?counts=1": httpAnswer({ items: [] }),
        "http:GET /consent": httpAnswer({
          dormancyDays: 60, autoSuggestAt: null, onboardingCompletedAt: null, seedConfirmedAt: null,
        }),
        "http:GET /hello": httpAnswer({}),
        "phone.account:settingsPage": {},
      },
    );
    try {
      await browserExpect.poll(() => page.evaluate(() => {
        const { asked } = (window as unknown as {
          __native: { asked: { kind: string; do?: string; pane?: string }[] };
        }).__native;
        return asked.filter((ask) =>
          ask.kind === "phone.account" && ask.do === "settingsPage" && ask.pane === "setup"
        ).length;
      })).toBe(1);
      expect(new URL(page.url()).searchParams.has("epoch")).toBe(true);
    } finally {
      await close();
    }
  }, 120_000);

  const access = httpAnswer({
    metered: true, access: "open", lifecycle: { state: "active" },
    storage: { usedBytes: 200_000_000, limitBytes: 1_000_000_000, offer: { current: { plan: "plus" } },
      mailboxes: [{ id: "metered-mailbox", usedBytes: 200_000_000, letters: 2000, expectedBytes: 400_000_000 }] },
  });
  const awayRow = { enabled: true, body: "Back on Monday", startsAt: null, endsAt: null, audience: "everyone", throttle: "per_day" };
  const dataReplies = {
    "http:GET /account/access": access,
    "http:GET /mailboxes": httpAnswer({ items: [
      { id: "metered-mailbox", displayName: "Fixture mailbox", address: ["mailbox", "example.invalid"].join("@") },
    ] }),
    "http:GET /account/ai": httpAnswer({ aiEnabled: true }),
    "http:PATCH /account/ai": httpAnswer({ aiEnabled: false }),
    "http:GET /consent": httpAnswer({ draftReplies: true, dormancyDays: 28 }),
    "http:PATCH /consent/settings": httpAnswer({ draftReplies: false }),
    "http:GET /away-responder": httpAnswer(awayRow),
    "http:PUT /away-responder": httpAnswer({ ...awayRow, body: "Back on Tuesday" }),
  };

  it.each([
    { pane: "ai", value: "Use AI for suggestions and drafts" },
    { pane: "away", value: "Away responder" },
    { pane: "billing", value: "Plus" },
    { pane: "storage", value: "200 MB" },
  ])("draws $pane from the paired account without purchase controls", async ({ pane, value }) => {
    const { page, close } = await drawn({ ...CONFIG, language: "en", place: `#/settings/${pane}` }, [], undefined, undefined, {}, undefined, undefined, dataReplies);
    try {
      await browserExpect(page.getByText(value, { exact: true }).last()).toBeVisible({ timeout: 1400 });
      await browserExpect(page.getByRole("link", { name: /plan|subscribe|payment|storage/i })).toHaveCount(0);
      await browserExpect(page.getByRole("button", { name: /change plan|subscribe|payment|add storage/i })).toHaveCount(0);
    } finally { await close(); }
  }, 120_000);

  it.each([
    { label: "Use AI for suggestions and drafts", method: "PATCH", path: "/account/ai" },
    { label: "Draft reply", method: "PATCH", path: "/consent/settings" },
  ])("saves $label on the paired account", async ({ label, method, path }) => {
    const { page, close } = await drawn({ ...CONFIG, language: "en", place: "#/settings/ai" }, [], undefined, undefined, {}, undefined, undefined, dataReplies);
    try {
      const toggle = page.getByRole("switch", { name: label, exact: true });
      await browserExpect(toggle).toHaveAttribute("aria-checked", "true", { timeout: 1400 });
      await toggle.click();
      await browserExpect.poll(() => page.evaluate(({ method, path }) => {
        const { asked } = (window as unknown as { __native: { asked: { method?: string; path?: string }[] } }).__native;
        return asked.filter((ask) => ask.method === method && ask.path === path).length;
      }, { method, path })).toBe(1);
      await browserExpect(toggle).toHaveAttribute("aria-checked", "false");
    } finally { await close(); }
  }, 120_000);

  it("saves an Away message after the person confirms the edit", async () => {
    const { page, close } = await drawn({ ...CONFIG, language: "en", place: "#/settings/away" }, [], undefined, undefined, {}, undefined, undefined, dataReplies);
    try {
      const message = page.getByRole("textbox", { name: "Message", exact: true });
      await browserExpect(message).toHaveValue("Back on Monday", { timeout: 1400 });
      await message.fill("Back on Tuesday");
      await page.getByRole("button", { name: "Save", exact: true }).last().click();
      await browserExpect.poll(() => page.evaluate(() => {
        const { asked } = (window as unknown as { __native: { asked: { method?: string; path?: string }[] } }).__native;
        return asked.filter((ask) => ask.method === "PUT" && ask.path === "/away-responder").length;
      })).toBe(1);
      await browserExpect(message).toHaveValue("Back on Tuesday");
    } finally { await close(); }
  }, 120_000);

  const fixtureIdentity = { scope: "full", user: {
    accountId: CONFIG.accountId, email: ["person", "example.invalid"].join("@"), displayName: "Fixture Person",
    twofaEnrolled: { totp: true, webauthn: true, recoveryCodes: true },
  } };
  const pairRow = { id: "paired-elsewhere", label: "Spare device", grant: "device-pair", status: "live", createdAt: "2026-11-04T10:00:00Z", expiresAt: "2026-11-04T10:05:00Z" };
  const accountReplies = {
    "http:GET /auth/session": httpAnswer(fixtureIdentity),
    "http:POST /auth/password": httpAnswer({ revoked: 2 }),
    "http:GET /devices": httpAnswer({ items: [
      { id: "remote-device", kind: "mobile-android", label: "Travel phone", current: false, createdAt: pairRow.createdAt, lastSeenAt: pairRow.createdAt },
      { id: "remote-browser", kind: "web", label: "", named: false, current: false, createdAt: pairRow.createdAt, lastSeenAt: pairRow.createdAt },
    ] }),
    "http:DELETE /devices/remote-device": httpAnswer({}),
    "http:POST /devices/revoke-web-sessions": httpAnswer({ revoked: 1 }),
    "http:POST /auth/2fa/recovery-codes": httpAnswer({ codes: ["fixture-code"] }),
    "http:POST /auth/2fa/totp/enroll": httpAnswer({
      ...enrollmentFixture(),
    }),
    "http:DELETE /auth/2fa/totp": httpAnswer({}),
    "phone.account:pairs": { result: httpAnswer({ items: [pairRow, { ...pairRow, id: "other-invite", grant: "invite", label: "Spare invitation" }] }) },
    "phone.account:mint": { result: httpAnswer({ id: "new-link", label: "Fixture link", expiresAt: pairRow.expiresAt, link: "https://example.invalid/pair#fixture" }) },
    "phone.account:revoke": { result: httpAnswer({}) },
    "phone.account:activate": { result: httpAnswer({}) },
    "phone.account:deletePage": {},
  };
  const openedAccount = (pane: string, setting: ShellConfig["setting"] = "selfHosted") =>
    drawn({ ...CONFIG, setting, language: "en", place: `#/settings/${pane}` }, [], undefined, undefined, {}, undefined, undefined, accountReplies);

  it.each([
    { pane: "account", words: "Fixture Person" },
    { pane: "devices", words: "Travel phone" },
    { pane: "invites", words: "Spare invitation" },
    { pane: "security", words: "Authenticator app" },
  ])("reads $pane for the current server account", async ({ pane, words }) => {
    const { page, close } = await openedAccount(pane);
    try {
      await browserExpect(page.getByText(words, { exact: true }).first()).toBeVisible({ timeout: 1400 });
    } finally { await close(); }
  }, 120_000);

  function askedFor(page: import("@playwright/test").Page, kind: string, verb: string) {
    return browserExpect.poll(() => page.evaluate(({ kind, verb }) => {
      const { asked } = (window as unknown as { __native: { asked: { kind: string; method?: string; path?: string; do?: string; act?: string }[] } }).__native;
      return asked.filter((ask) => ask.kind === kind && (ask.do ?? ask.act ?? `${ask.method} ${ask.path}`) === verb).length;
    }, { kind, verb }), { timeout: 1400 }).toBe(1);
  }

  const calendarAccount = (pane: string, replies: Readonly<Record<string, object>> = {}) =>
    drawn({ ...CONFIG, app: "ohcal", setting: "selfHosted", language: "en", place: `#/cal/calendars/${pane}` },
      [], undefined, undefined, {}, undefined, undefined, {
        ...accountReplies, "http:GET /auth/session": httpAnswer({ ...fixtureIdentity, scope: "calendar" }),
        ...replies,
      });

  it("shows the calendar account identity and deletion link without password management", async () => {
    const { page, close } = await calendarAccount("account");
    try {
      await browserExpect(page.getByText("Fixture Person", { exact: true }).first()).toBeVisible({ timeout: 1600 });
      await browserExpect(page.getByRole("button", { name: "Change password", exact: true })).toHaveCount(0);
      await page.getByRole("button", { name: "Delete my account", exact: true }).click();
      await askedFor(page, "phone.account", "deletePage");
    } finally { await close(); }
  }, 120_000);

  it("withholds a calendar session identity belonging to a different account", async () => {
    const { page, close } = await calendarAccount("account", {
      "http:GET /auth/session": httpAnswer({
        scope: "calendar", user: { ...fixtureIdentity.user, accountId: "other-account" },
      }),
    });
    try {
      await browserExpect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible({ timeout: 1600 });
      await browserExpect(page.getByText("Fixture Person", { exact: true })).toHaveCount(0);
      await browserExpect(page.getByRole("button", { name: "Delete my account", exact: true })).toHaveCount(0);
    } finally { await close(); }
  }, 120_000);

  it("shows calendar security status without factor management", async () => {
    const { page, close } = await calendarAccount("security");
    try {
      await browserExpect(page.getByText("Authenticator app", { exact: true })).toBeVisible({ timeout: 1600 });
      for (const name of ["Replace recovery codes", "Replace authenticator", "Remove authenticator"]) {
        await browserExpect(page.getByRole("button", { name, exact: true })).toHaveCount(0);
      }
    } finally { await close(); }
  }, 120_000);

  it("verifies a calendar account's factor when signing out a device without offering pairing links", async () => {
    const { page, close } = await calendarAccount("devices", {
      "http:DELETE /devices/remote-device": [
        { ...httpAnswer({ error: { code: "step_up_required" } }), status: 403 }, httpAnswer({}),
      ],
      "http:POST /auth/step-up/totp": httpAnswer({}),
    });
    try {
      await browserExpect(page.getByText("Travel phone", { exact: true })).toBeVisible({ timeout: 1600 });
      await page.getByRole("button", { name: "Sign out", exact: true }).first().click();
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("button", { name: "Sign out", exact: true }).click({ timeout: 1600 });
      await browserExpect(dialog.getByRole("button", { name: "Use a recovery code instead", exact: true }))
        .toBeVisible({ timeout: 1600 });
      await dialog.getByLabel("Six-digit code from your authenticator app", { exact: true }).fill("123456", { timeout: 1600 });
      await dialog.getByRole("button", { name: "Verify code", exact: true }).click();
      await askedFor(page, "http", "POST /auth/step-up/totp");
      await browserExpect.poll(() => page.evaluate(() => {
        const { asked } = (window as unknown as { __native: { asked: { kind: string; method?: string; path?: string }[] } }).__native;
        return asked.filter((ask) => ask.method === "DELETE" && ask.path === "/devices/remote-device").length;
      })).toBe(2);
      await browserExpect(page.getByRole("button", { name: "Add a device", exact: true })).toHaveCount(0);
      expect(await page.evaluate(() => {
        const { asked } = (window as unknown as { __native: { asked: { kind: string; do?: string }[] } }).__native;
        return asked.some((ask) => ask.kind === "phone.account" && ask.do === "pairs");
      })).toBe(false);
    } finally { await close(); }
  }, 120_000);

  it("changes the server password using the same form as the web", async () => {
    const { page, close } = await openedAccount("account");
    try {
      await page.getByRole("button", { name: "Change password", exact: true }).click({ timeout: 1400 });
      await page.getByLabel("Current password", { exact: true }).fill("fixture-original");
      await page.getByLabel("New password", { exact: true }).fill("fixture-replacement");
      await page.getByLabel("New password, once more", { exact: true }).fill("fixture-replacement");
      await page.getByRole("button", { name: "Change password", exact: true }).click();
      await askedFor(page, "http", "POST /auth/password");
      await browserExpect(page.getByText(/2 other sessions were signed out/)).toBeVisible();
    } finally { await close(); }
  }, 120_000);

  it.each([
    { pane: "account", button: "Delete my account", kind: "phone.account", verb: "deletePage" },
    { pane: "account", button: "Sign out", kind: "act", verb: "signOut" },
    { pane: "devices", button: "Servers", kind: "act", verb: "openServers" },
    { pane: "devices", button: "Add a device", kind: "phone.account", verb: "mint" },
    { pane: "devices", button: "Revoke", kind: "phone.account", verb: "revoke" },
    { pane: "devices", button: "Sign out", confirm: "Sign out", kind: "http", verb: "DELETE /devices/remote-device" },
    { pane: "devices", button: "Sign out all", confirm: "Sign out all", kind: "http", verb: "POST /devices/revoke-web-sessions" },
    { pane: "invites", button: "Make an invite link", kind: "phone.account", verb: "mint" },
    { pane: "invites", button: "Revoke", kind: "phone.account", verb: "revoke" },
    { pane: "security", button: "Replace recovery codes", confirm: "Replace them", kind: "http", verb: "POST /auth/2fa/recovery-codes" },
    { pane: "security", button: "Remove authenticator", kind: "http", verb: "DELETE /auth/2fa/totp" },
  ])("runs $button from $pane on the signed-in phone", async ({ pane, button, confirm, kind, verb }) => {
    const { page, close } = await openedAccount(pane);
    try {
      await page.getByRole("button", { name: button, exact: true }).first().click({ timeout: 1400 });
      if (confirm) await page.getByRole("dialog").getByRole("button", { name: confirm, exact: true }).click({ timeout: 1400 });
      await askedFor(page, kind, verb);
    } finally { await close(); }
  }, 120_000);

  it("enrols an authenticator only after the entered code is confirmed", async () => {
    const { page, close } = await openedAccount("security");
    try {
      await page.getByRole("button", { name: "Replace authenticator", exact: true }).click({ timeout: 1400 });
      await askedFor(page, "http", "POST /auth/2fa/totp/enroll");
      await browserExpect(page.getByRole("img", { name: "Authenticator setup QR code" })).toBeVisible({ timeout: 1400 });
      await page.getByLabel("6-digit code", { exact: true }).fill("123456");
      await page.getByRole("button", { name: "Turn it on", exact: true }).click();
      await askedFor(page, "phone.account", "activate");
    } finally { await close(); }
  }, 120_000);

  const stepRequired = {
    ...httpAnswer({ error: { code: "step_up_required" } }), status: 403,
  };
  const futureLink = accountReplies["phone.account:mint"];

  it("offers the browser when a paired account can confirm only with a passkey", async () => {
    const passkeyOnly = { ...fixtureIdentity, user: { ...fixtureIdentity.user, twofaEnrolled: { webauthn: true } } };
    const { page, close } = await drawn({ ...CONFIG, language: "en", place: "#/settings/devices" }, [], undefined, undefined, {}, undefined, undefined, {
      ...accountReplies, "phone.account:mint": { result: stepRequired },
      "http:GET /auth/session": httpAnswer(passkeyOnly), "phone.account:settingsPage": {},
    });
    try {
      await page.getByRole("button", { name: "Add a device", exact: true }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("button", { name: "Open in browser", exact: true }).click({ timeout: 1500 });
      await askedFor(page, "phone.account", "settingsPage");
      await askedFor(page, "phone.account", "mint");
      await browserExpect(dialog).toHaveCount(0);
    } finally { await close(); }
  }, 120_000);

  it.each([
    { label: "Six-digit code from your authenticator app", path: "/auth/step-up/totp", choice: null },
    { label: "One of the recovery codes you saved", path: "/auth/step-up/recovery-code", choice: "Use a recovery code instead" },
  ])("retries issuing the device link once after $label verifies", async ({ label, path, choice }) => {
    const { page, close } = await drawn({ ...CONFIG, language: "en", place: "#/settings/devices" }, [], undefined, undefined, {}, undefined, undefined, {
      ...accountReplies, "phone.account:mint": [{ result: stepRequired }, futureLink],
      [`http:POST ${path}`]: httpAnswer({}),
    });
    try {
      await page.getByRole("button", { name: "Add a device", exact: true }).click();
      const dialog = page.getByRole("dialog");
      if (choice) await dialog.getByRole("button", { name: choice, exact: true }).click();
      await dialog.getByLabel(label, { exact: true }).fill("123456");
      await dialog.getByRole("button", { name: "Verify code", exact: true }).click();
      await askedFor(page, "http", `POST ${path}`);
      await browserExpect(page.getByRole("img", { name: /pairing link as a QR code/ })).toBeVisible();
      await browserExpect.poll(() => page.evaluate(() => {
        const { asked } = (window as unknown as { __native: { asked: { kind: string; do?: string }[] } }).__native;
        return asked.filter((ask) => ask.kind === "phone.account" && ask.do === "mint").length;
      })).toBe(2);
    } finally { await close(); }
  }, 120_000);

  it("shows mailbox use and the account total in phone Storage", async () => {
    const { page, close } = await drawn({ ...CONFIG, language: "en", place: "#/settings/storage" }, [], undefined, undefined, {}, undefined, undefined, dataReplies);
    try {
      const table = page.getByRole("table", { name: "Mailboxes", exact: true });
      await browserExpect(table.getByRole("row", { name: /Fixture mailbox/ })).toContainText("400 MB", { timeout: 1400 });
      await browserExpect(table.getByRole("row", { name: /Total/ })).toContainText("200 MB");
      await browserExpect(page.getByText("Storage mails", { exact: true })).toHaveCount(0);
    } finally { await close(); }
  }, 120_000);

  it("keeps account-only panes empty on a standalone phone and leaves the local responder available", async () => {
    const { page, close } = await drawn({ ...CONFIG, setting: "standalone", language: "en", place: "#/settings/devices" }, [], undefined, undefined, {}, undefined, undefined, dataReplies);
    try {
      await browserExpect(page.getByRole("button", { name: "Servers", exact: true })).toBeVisible();
      await browserExpect(page.getByRole("switch", { name: "Use AI for suggestions and drafts" })).toHaveCount(0);
      const requests = await page.evaluate(() => {
        const { asked } = (window as unknown as { __native: { asked: { kind: string; method?: string; path?: string }[] } }).__native;
        return {
          hosted: asked.some((ask) => ask.kind === "phone.account"),
          paths: asked.filter((ask) => ask.path?.startsWith("/account/"))
            .map(({ kind, method, path }) => ({ kind, method, path })),
        };
      });
      expect(requests.hosted).toBe(false);
      // The local engine mounts screening. Its Action preference is the only read under this prefix.
      expect(requests.paths).toEqual([{ kind: "http", method: "GET", path: "/account/screening?needsAction=1" }]);
      const back = page.getByRole("button", { name: "Back to Settings", exact: true });
      await browserExpect(back).toBeVisible({ timeout: 1400 });
      await browserExpect(page.getByRole("heading", { name: "Devices", exact: true })).toBeVisible();
      await back.click();
      await page.getByRole("button", { name: "Away responder", exact: true }).click();

      await browserExpect(page.getByRole("textbox", { name: "Message", exact: true })).toHaveValue("Back on Monday");
      await browserExpect(page.getByText("Replies are sent while ohmail is open on this phone.", { exact: true })).toBeVisible();
    } finally { await close(); }
  }, 120_000);

  it.each([
    { setting: "standalone", name: "Fixture phone", note: "Replies are sent while ohmail is open on this phone." },
    { setting: "desktopHost", name: "Fixture desktop", note: "Replies are sent while ohmail is open on Fixture desktop." },
  ] as const)("names the running organizer for Away on $setting", async ({ setting, name, note }) => {
    const { page, close } = await drawn({ ...CONFIG, serverName: name, setting, language: "en", place: "#/settings/away" },
      [], undefined, undefined, {}, undefined, undefined, {
        ...dataReplies, "phone.organize:read": { rows: [{
          id: "fixture-mailbox", tag: "reader", notes: ["A different install organizes this mailbox."], warnings: [],
        }] },
      });
    try {
      await browserExpect(page.getByText(note, { exact: true })).toBeVisible({ timeout: 1200 });
      if (setting === "standalone") {
        await browserExpect(page.getByText("A different install organizes this mailbox.", { exact: true })).toBeVisible();
      }
    } finally { await close(); }
  }, 120_000);

  it("only offers to save a changed phone Away responder", async () => {
    const { page, close } = await drawn({ ...CONFIG, language: "en", place: "#/settings/away" },
      [], undefined, undefined, {}, undefined, undefined, dataReplies);
    try {
      await browserExpect(page.getByRole("textbox", { name: "Message" })).toHaveValue("Back on Monday");
      await browserExpect(page.getByText("At most once a day", { exact: true })).toBeVisible();
      const save = page.getByRole("button", { name: "Save", exact: true });
      await browserExpect(save).toHaveCount(0);
      await page.getByRole("textbox", { name: "Message" }).fill("Back on Tuesday");
      await browserExpect(save).toBeVisible();
      await page.getByRole("button", { name: "Discard changes", exact: true }).click();
      await browserExpect(page.getByRole("textbox", { name: "Message" })).toHaveValue("Back on Monday");
      await browserExpect(save).toHaveCount(0);
      await page.getByRole("textbox", { name: "Message" }).fill("Back on Tuesday");
      await save.click();
      await askedFor(page, "http", "PUT /away-responder");
      await browserExpect(save).toHaveCount(0);
    } finally { await close(); }
  }, 120_000);

  it("lists only applicable Settings on the standalone phone", async () => {
    const { page, close } = await drawn({ ...CONFIG, setting: "standalone", language: "en", place: "#/settings" });
    try {
      await browserExpect(page.getByRole("button", { name: "Away responder", exact: true })).toBeVisible();
      for (const name of ["Account", "AI", "Subscription", "Storage", "Invites", "Security"]) {
        await browserExpect(page.getByRole("button", { name, exact: true })).toHaveCount(0);
      }
    } finally { await close(); }
  }, 120_000);

  it.each([
    { state: "active", date: null },
    { state: "trialing", date: "Wed 18 Nov" },
  ])("shows only dates the subscription reports for $state", async ({ state, date }) => {
    const { page, close } = await drawn({ ...CONFIG, language: "en", place: "#/settings/billing" },
      [], undefined, undefined, {}, undefined, undefined, {
        "http:GET /account/access": httpAnswer({ metered: true, lifecycle: { state, trialEndsAt: "2026-11-18T12:00:00Z" }, trialProgress: state === "trialing" ? { day: 8, total: 14 } : undefined }),
      });
    try {
      await browserExpect(page.getByText(state === "active" ? "Active" : "Trial", { exact: true })).toBeVisible();
      await browserExpect(page.getByText("Renewal date", { exact: true })).toHaveCount(0);
      if (date) {
        await browserExpect(page.getByText(date, { exact: true })).toBeVisible({ timeout: 1300 });
        await browserExpect(page.getByText("8 of 14", { exact: true })).toBeVisible();
      }
    } finally { await close(); }
  }, 120_000);

  it("explains what counts against phone Storage without opening a plan", async () => {
    const { page, close } = await drawn({ ...CONFIG, language: "en", place: "#/settings/storage" },
      [], undefined, undefined, {}, undefined, undefined, dataReplies);
    try {
      await browserExpect(page.getByText("Attachments", { exact: true })).toBeVisible({ timeout: 1400 });
      await page.getByRole("button", { name: "What counts", exact: true }).click();
      await browserExpect(page.getByText("Only message text counts, excluding attachments.", { exact: true })).toBeVisible();
    } finally { await close(); }
  }, 120_000);

  it("opens the legal pages from phone About", async () => {
    const { page, close } = await drawn({ ...CONFIG, language: "en", place: "#/settings/about" },
      [], undefined, undefined, {}, undefined, undefined, {
        ...dataReplies, "http:GET /mailboxes": httpAnswer({ items: [
          { id: "mailbox", address: ["here", "example.invalid"].join("@"), status: "connected" },
        ] }),
      });
    try {
      await browserExpect(page.getByRole("group", { name: "Mailboxes", exact: true }).getByText("1", { exact: true })).toBeVisible({ timeout: 1400 });
      for (const name of ["Privacy", "Subprocessors", "Imprint"]) {
        await page.getByRole("button", { name, exact: true }).click({ timeout: 1300 });
      }
      await browserExpect.poll(() => page.evaluate(() => {
        const { asked } = (window as unknown as { __native: { asked: { act?: string }[] } }).__native;
        return asked.filter((ask) => ask.act === "about.page").length;
      })).toBe(3);
    } finally { await close(); }
  }, 120_000);

  it("lets someone cancel native sign-out and return to an active Account pane", async () => {
    const { page, close } = await openedAccount("account");
    try {
      const signOut = page.getByRole("button", { name: "Sign out", exact: true });
      await signOut.click();
      await askedFor(page, "act", "signOut");
      await browserExpect(signOut).toBeEnabled({ timeout: 1400 });
    } finally { await close(); }
  }, 120_000);

  it("opens New mail from phone Settings and shows the device's answer to each choice", async () => {
    const { page, close } = await drawn({ ...CONFIG, language: "en" }, [], undefined, undefined, {
      wake: {
        os: "android", state: { k: "no_distributor" },
        choices: [{ id: "fixture.helper", name: "Wake helper" }], chosen: null, busy: false,
      },
    });
    try {
      await page.getByRole("button", { name: "More", exact: true }).click();
      await page.getByRole("dialog", { name: "More" }).getByRole("button", { name: "Settings", exact: true }).click({ timeout: 4_000 });
      const notifications = page.getByRole("button", { name: "Notifications", exact: true });
      await notifications.click();
      const choice = page.getByRole("radio", { name: "Wake helper" });
      const off = page.getByRole("radio", { name: "None" });
      await browserExpect(page.getByText("New mail", { exact: true })).toBeVisible();
      await browserExpect(off).toBeChecked();
      await choice.click();
      await browserExpect(choice).toBeChecked();
      await off.click();
      await browserExpect(off).toBeChecked();
      await browserExpect(page.getByText("Choose a push distributor to receive notifications.", { exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Back to Settings" }).click();
      await browserExpect(notifications).toBeVisible();
      const wakeRequests = await page.evaluate(() => {
        const native = (window as unknown as { __native: { asked: { kind: string; do?: string; distributor?: string }[] } }).__native;
        return native.asked.filter((a) => a.kind === "phone.wake").map((a) => [a.do, a.distributor]);
      });
      expect(wakeRequests).toEqual([["read", undefined], ["choose", "fixture.helper"], ["off", undefined]]);
    } finally {
      await close();
    }
  }, 120_000);

  it("opens General on this phone and writes only the sender name it edits", async () => {
    const { page, close } = await drawn({ ...CONFIG, language: "en", setting: "standalone" }, [], undefined, undefined, {
      names: [
        { id: "first", address: "First mailbox", name: "First name" },
        { id: "second", address: "Second mailbox", name: "Second name" },
      ],
      refuseFirstNameRead: true,
      refuseName: "Refused name",
    });
    try {
      await page.getByRole("button", { name: "More", exact: true }).click();
      await page.getByRole("dialog", { name: "More" }).getByRole("button", { name: "Settings", exact: true }).click();
      const general = page.getByRole("button", { name: "General", exact: true });
      await general.click({ timeout: 4_000 });
      const first = page.getByRole("textbox", { name: "First mailbox" });
      const second = page.getByRole("textbox", { name: "Second mailbox" });
      await browserExpect(page.getByText("Your name", { exact: true })).toBeVisible();
      await browserExpect(page.getByRole("status").filter({ hasText: "This part of ohmail couldn't load." })).toBeVisible();
      await page.getByRole("button", { name: "Try again", exact: true }).click();
      await browserExpect(first).toHaveValue("First name");
      await browserExpect(second).toHaveValue("Second name");
      await second.fill("n".repeat(101));
      await second.press("Enter");
      await browserExpect(page.getByText("Your name can hold up to 100 characters, on one line.")).toBeVisible();
      await second.fill("Refused name");
      await second.press("Enter");
      await browserExpect(page.getByText("That did not save, so try again.")).toBeVisible();
      await browserExpect(second).toHaveValue("Refused name");
      await second.fill("Updated sender name");
      await second.press("Enter");
      await browserExpect(page.getByText("Saved", { exact: true })).toBeVisible();
      await browserExpect.poll(() => page.evaluate(() => {
        const native = (window as unknown as { __native: { asked: { kind: string; path?: string; name?: string }[] } }).__native;
        const saved = native.asked.findIndex((entry) => entry.kind === "phone.name" && entry.name === "Updated sender name");
        return saved < 0 ? 0 : native.asked.slice(saved + 1).filter((entry) => entry.kind === "http" && entry.path?.split("?")[0] === "/sync").length;
      }), { timeout: 4_000 }).toBe(1);
      await browserExpect(first).toHaveValue("First name");
      await page.getByRole("button", { name: "Back to Settings" }).click();
      await general.click();
      await browserExpect(second).toHaveValue("Updated sender name");
      const writes = await page.evaluate(() => {
        const native = (window as unknown as { __native: { asked: { kind: string; do?: string; mailboxId?: string; name?: string }[] } }).__native;
        return native.asked.filter((a) => a.kind === "phone.name" && a.do === "save").map((a) => [a.mailboxId, a.name]);
      });
      expect(writes).toEqual([["second", "Refused name"], ["second", "Updated sender name"]]);
    } finally {
      await close();
    }
  }, 120_000);

  it("shows the local recovery sentence when neither language file can open", async () => {
    const { page, close } = await drawn({ ...CONFIG, language: "de" }, [], undefined, undefined, {}, undefined, undefined, {}, ["de", "en"]);
    try {
      const words = pageCatalogue().de as { viewError: { title: string } };
      await browserExpect(page.getByRole("alert")).toHaveText(words.viewError.title);
    } finally {
      await close();
    }
  }, 60_000);

  const loadedLanguages = (page: import("@playwright/test").Page) => page.evaluate(() =>
    performance.getEntriesByType("resource").flatMap(({ name }) =>
      new URL(name).pathname.match(/shell-(en|de)-[a-f0-9]+\.js$/)?.slice(1) ?? []),
  );

  it("keeps a paired phone from asking for standalone sender names", async () => {
    const { page, close } = await drawn({ ...CONFIG, language: "en" }, [], undefined, undefined, {}, undefined, undefined, {
      "act:language.set": { language: "de" },
    });
    try {
      await page.getByRole("button", { name: "More", exact: true }).click();
      await page.getByRole("dialog", { name: "More" }).getByRole("button", { name: "Settings", exact: true }).click();
      await browserExpect(page.getByRole("button", { name: "Notifications", exact: true })).toBeVisible();
      await page.getByRole("button", { name: "General", exact: true }).click();
      await browserExpect(page.getByText("Appearance", { exact: true })).toBeVisible();
      await browserExpect(page.getByText("Your name", { exact: true })).toHaveCount(0);
      await page.getByRole("button", { name: "Dark", exact: true }).click();
      await browserExpect(page.locator("html")).toHaveAttribute("data-scheme", "dark");
      expect(await loadedLanguages(page)).toEqual(["en"]);
      await page.getByRole("radio", { name: "Deutsch", exact: true }).click();
      await browserExpect(page.getByRole("heading", { name: "Allgemein", exact: true })).toBeVisible();
      expect(await loadedLanguages(page)).toEqual(["en", "de"]);
      expect(new URL(page.url()).hash).toBe("#/settings/general");
      const askedForName = await page.evaluate(() => {
        const native = (window as unknown as { __native: { asked: { kind: string }[] } }).__native;
        return native.asked.some((entry) => entry.kind === "phone.name");
      });
      expect(askedForName).toBe(false);
    } finally {
      await close();
    }
  }, 120_000);

  it("first entry to Search through More on the built phone takes the keyboard to the field", async () => {
    const { page, close } = await drawn({ ...CONFIG, language: "en", os: "ios" }, [], undefined, { width: 402, height: 874 });
    try {
      await page.getByRole("navigation", { name: "Places" }).getByRole("button", { name: /^More/ }).tap();
      await page.locator(".fr-railsheet").getByRole("button", { name: /^Search/ }).tap();
      const field = page.getByRole("textbox", { name: "Search", exact: true });
      await field.waitFor();
      expect(await field.evaluate((el) => el === document.activeElement)).toBe(true);
      await field.tap();
      expect(await field.evaluate((el) => el === document.activeElement)).toBe(true);
    } finally {
      await close();
    }
  }, 120_000);

  for (const [language, places] of [["en", "Places"], ["de", "Orte"]] as const) {
    it(`draws the frame in its ${language} words, says it drew, and asks nothing of any address`, async () => {
      const { page, left, outside, close } = await drawn({ ...CONFIG, language });
      try {
        expect(await loadedLanguages(page)).toEqual([language]);
        const dock = page.getByRole("navigation", { name: places });
        await expect(dock.count()).resolves.toBe(1);
        const asked = await page.evaluate(() => (window as unknown as { __native: { asked: { kind: string; path?: string }[] } }).__native.asked);
        // Words first, then the setting, then the copy's queue from the keeper, before any request of the engine's.
        expect(asked.slice(0, 2).map((a) => a.kind)).toEqual(["kept", "config"]);
        expect(asked.filter((a) => a.kind === "http").every((a) => a.path!.startsWith("/") && !a.path!.startsWith("//"))).toBe(true);
        expect(asked.filter((a) => a.kind === "ready")).toHaveLength(1);
        expect(left).toEqual([]);
        expect(outside).toEqual([]);
      } finally {
        await close();
      }
    }, 120_000);
  }

  it("reads the measured backup state and shares only after a second press", async () => {
    const { page, left, outside, close } = await drawn(
      { ...CONFIG, language: "en", os: "ios", place: "#/settings/about" }, [], undefined, undefined,
      undefined, undefined, undefined, {
        "act:backup.read": { backup: "included" },
        "phone.diagnostics:write": { fileName: "diagnostic.json" },
        "phone.diagnostics:share": { shared: false },
      },
    );
    try {
      await page.getByText("Backups can include local mail. Pairing is excluded.", { exact: true }).waitFor();
      await page.getByText("After uninstall, pairing lasts until relaunch unless revoked under Devices.", { exact: true }).waitFor();
      const share = page.getByRole("button", { name: "Share file" });
      expect(await share.count()).toBe(0);
      await page.getByRole("button", { name: "Write file" }).click();
      await page.getByText("Saved diagnostic.json on this phone.", { exact: true }).waitFor();
      const diagnosticPresses = () => page.evaluate(() => {
        const native = (window as unknown as { __native: { asked: { kind: string; do?: string }[] } }).__native;
        return native.asked.filter((a) => a.kind === "phone.diagnostics").map((a) => a.do);
      });
      expect(await diagnosticPresses()).toEqual(["write"]);
      await share.click();
      await page.getByText("The file stayed on this phone because sharing failed.", { exact: true }).waitFor();
      expect(await diagnosticPresses()).toEqual(["write", "share"]);
      expect(await share.isEnabled()).toBe(true);
      expect(left).toEqual([]);
      expect(outside).toEqual([]);
    } finally {
      await close();
    }
  }, 120_000);

  it("asks before handing back the mailbox shown in Settings", async () => {
    const row = {
      id: "mailbox", address: "Current mailbox", tag: "organizing", notes: [], warnings: [],
      start: false, stop: true, explainBackground: false, notifications: false,
    };
    const { page, close } = await drawn(
      { ...CONFIG, setting: "standalone", language: "en", place: "#/settings/mailboxes" }, [], undefined, undefined,
      undefined, undefined, undefined, { "phone.organize:read": { rows: [row] }, "phone.organize:stop": { rows: [] }, "phone.mailbox:list": { rows: [] } },
    );
    try {
      const stop = page.getByRole("button", { name: "Stop organizing here" });
      const dialog = page.getByRole("dialog");
      const stops = () => page.evaluate(() => {
        const native = (window as unknown as { __native: { asked: { kind: string; do?: string }[] } }).__native;
        return native.asked.filter((a) => a.kind === "phone.organize" && a.do === "stop").length;
      });
      await stop.click();
      await dialog.getByRole("button", { name: "Keep organizing" }).click();
      expect(await stops()).toBe(0);
      await stop.click();
      await dialog.getByRole("button", { name: "Hand the mailbox back" }).click();
      expect(await stops()).toBe(1);
    } finally {
      await close();
    }
  }, 120_000);

  it("returns to Trash from a deleted letter when the phone sends Back", async () => {
    const now = new Date().toISOString();
    const subject = "Deleted workshop note";
    const session = {
      profile: { accountId: CONFIG.accountId }, standalone: false, boundAccount: () => CONFIG.accountId,
      async send(route: string) {
        const { pathname, searchParams } = new URL(route, "https://app.example");
        if (pathname === "/sync/snapshot") return Response.json({ asOfSeq: 0, nextCursor: null, changes: [] });
        if (pathname === "/sync") return Response.json({
          changes: { creates: [], updates: [], moves: [], deletes: [] }, cursor: "MA", hasMore: false, serverTime: now,
        });
        if (pathname === "/messages" && searchParams.get("view") === "trash") return Response.json({
          items: [{
            id: "deleted", accountId: CONFIG.accountId, mailboxId: "mailbox", threadId: null, folder: "Trash",
            subject, from: { name: "Workshop", address: ["shop", "workshop.example"].join("@") },
            to: [], cc: [], date: now, updatedAt: now, unread: false, trashedAt: now, restoreTo: "INBOX", labels: [],
          }], nextCursor: null,
        });
        return Response.json({}, { status: 404 });
      },
    } as unknown as ShellSession;
    const http = new HttpDoor({ live: () => ({ session, scope: CONFIG.scope }), ready: () => true });
    const { page, close } = await drawn({ ...CONFIG, language: "en", place: "#/trash" }, [], undefined,
      { width: 390, height: 664 }, {}, undefined, http);
    try {
      const row = letterRow(page, { name: new RegExp(subject) });
      const reader = page.getByRole("region", { name: subject });
      await row.getByText(subject, { exact: true }).tap();
      await browserExpect(page).toHaveURL(/#\/trash\/m\/deleted$/);
      await browserExpect(reader.getByRole("button", { name: "Trash", exact: true })).toBeVisible();
      await page.evaluate(() => {
        (window as unknown as { __native: { back(id: number): void } }).__native.back(1);
      });
      await browserExpect(reader).toBeHidden();
      await browserExpect(row).toBeVisible();
      await browserExpect(page).toHaveURL(/#\/trash$/);
    } finally {
      await close();
    }
  }, 120_000);

  it("uses the shared mailbox editor on the standalone phone", async () => {
    const row = {
      id: "mailbox", address: "Current mailbox", status: "active", provider: "other", authKind: "password",
      errorCode: null, disabledReason: null, syncBlockedReason: null, syncBlockedSince: null, lastSyncAt: null,
    };
    const { page, close } = await drawn(
      { ...CONFIG, setting: "standalone", language: "en", place: "#/settings/mailboxes" }, [], undefined, undefined,
      undefined, undefined, undefined, {
        "phone.organize:read": { rows: [] },
        "phone.mailbox:list": { rows: [row] },
        "phone.mailbox:edit": { edited: { ok: true, value: null } },
      },
    );
    try {
      await page.getByRole("button", { name: /Current mailbox/ }).click();
      await page.getByRole("button", { name: "Edit", exact: true }).click();
      await page.getByLabel("App password for this mailbox", { exact: true }).fill("fixture password");
      await page.getByRole("button", { name: "Continue", exact: true }).click();
      await page.getByLabel("App password for this mailbox", { exact: true }).waitFor({ state: "hidden" });
      const operations = await page.evaluate(() => {
        const native = (window as unknown as { __native: { asked: { kind: string; do?: string }[] } }).__native;
        return native.asked.filter((a) => a.kind === "phone.mailbox").map((a) => a.do);
      });
      expect(operations.filter((action) => action === "edit")).toHaveLength(1);
      expect(await page.getByRole("button", { name: "Add a mailbox" }).count()).toBe(0);
      expect(await page.getByRole("button", { name: "Remove" }).count()).toBe(0);
    } finally {
      await close();
    }
  }, 120_000);

  for (const [label, draft] of [
    ["IMAP host", "fixture-server"],
    ["App password for this mailbox", "fixture password"],
  ] as const) {
    it(`keeps or discards the inline mailbox edit after Back with unsaved ${label}`, async () => {
      const row = {
        id: "mailbox", address: "Current mailbox", status: "active", provider: "other", authKind: "password",
        errorCode: null, disabledReason: null, syncBlockedReason: null, syncBlockedSince: null, lastSyncAt: null,
      };
      const { page, close } = await drawn(
        { ...CONFIG, setting: "standalone", language: "en", place: "#/settings/mailboxes" }, [], undefined, undefined,
        undefined, undefined, undefined, { "phone.organize:read": { rows: [] }, "phone.mailbox:list": { rows: [row] } },
      );
      try {
        await page.getByRole("button", { name: /Current mailbox/ }).click();
        await page.getByRole("button", { name: "Edit", exact: true }).click();
        const field = page.getByLabel(label, { exact: true });
        const back = (askId: number) => page.evaluate((id) => {
          (window as unknown as { __native: { back(id: number, delay: boolean): void } }).__native.back(id, false);
        }, askId);
        const dialog = page.getByRole("alertdialog");
        expect(await field.inputValue()).toBe("");
        // Typed but not saved: Back asks first, and the words stay while it asks.
        await field.fill(draft);
        await back(1);
        await dialog.getByRole("button", { name: "Keep editing" }).click({ timeout: 2500 });
        expect(await field.inputValue()).toBe(draft);

        // Discarded, Back leads from the section to the menu of the settings, and nothing was sent.
        await back(2);
        await dialog.getByRole("button", { name: "Discard changes" }).click();
        await field.waitFor({ state: "detached" });
        await page.waitForFunction(() => location.hash === "#/settings");
        const edits = await page.evaluate(() => {
          const native = (window as unknown as { __native: { asked: { kind: string; do?: string }[] } }).__native;
          return native.asked.filter((a) => a.kind === "phone.mailbox" && a.do === "edit").length;
        });
        expect(edits).toBe(0);
      } finally {
        await close();
      }
    }, 120_000);
  }

  /*
   * The page's words stand in the design's face, from the page's own files: the face the dock is set in is the first
   * a look of the design asks for, and asked for, a face of it loads from the files the page is served with. Without
   * the faces the browser draws a fallback face and `document.fonts` holds none.
   */
  it("draws its words in the design's face, loaded from the page's own files", async () => {
    const { page, left, outside, close } = await drawn({ ...CONFIG, language: "en" });
    try {
      const seen = await page.getByRole("navigation", { name: "Places" }).evaluate(async (dock) => {
        const unquoted = (family: string) => family.trim().replace(/^["']|["']$/g, "");
        const face = unquoted(getComputedStyle(dock).fontFamily.split(",")[0]!);
        // The page in this state shows no words yet (the dock is its icons), so it asks for its face as a word would.
        await document.fonts.load(`16px "${face}"`, "Ohbox Später");
        await document.fonts.ready;
        return { face, loaded: [...document.fonts].filter((f) => f.status === "loaded").map((f) => unquoted(f.family)) };
      });
      const asked = Object.values(design.faces).flatMap((face) => Object.values(face))
        .flatMap((look) => [look["f-text"], look["f-display"]].map((stack) => stack.split(",")[0]!.replaceAll('"', "")));
      expect(asked).toContain(seen.face);
      expect(seen.loaded).toContain(seen.face);
      expect(left).toEqual([]);
      expect(outside).toEqual([]);
    } finally {
      await close();
    }
  }, 120_000);

  /*
   * The frame stands #root at its parent's height, and the page's own document is that parent's parent: it hands html
   * and body the window's box. Without it the frame has no height at all, and the dock at its foot stands above the
   * window. The phone held upright, then turned.
   */
  for (const size of [{ width: 390, height: 844 }, { width: 844, height: 390 }]) {
    it(`stands the frame at the window's box at ${size.width} by ${size.height}, its dock inside it, and the document does not scroll`, async () => {
      const { page, close } = await drawn({ ...CONFIG, language: "en" }, [], undefined, size);
      try {
        const seen = await page.getByRole("navigation", { name: "Places" }).evaluate((dock) => {
          const frame = dock.closest("#root > *")!.getBoundingClientRect();
          window.scrollTo(0, 10_000);
          const foot = dock.getBoundingClientRect();
          return {
            frame: { x: Math.round(frame.x), y: Math.round(frame.y), width: Math.round(frame.width), height: Math.round(frame.height) },
            dockInside: foot.top >= 0 && foot.bottom <= window.innerHeight,
            scrolled: window.scrollY,
          };
        });
        expect(seen).toEqual({ frame: { x: 0, y: 0, ...size }, dockInside: true, scrolled: 0 });
      } finally {
        await close();
      }
    }, 120_000);
  }

  it("judges its storage at the start by the scope native names: this mailbox's word comes back, another mailbox's letter stays", async () => {
    const mine = `ohmail.ui.compose.${CONFIG.scope}.phone`;
    const session = `ohmail.compose.session.${CONFIG.scope}.phone`;
    const theirs = `ohmail.ui.compose.p${"b".repeat(32)}.c1`;
    // Another mailbox's page left its refused letter and a reply under no owner's name; this mailbox's keeper holds a
    // letter the storage lacks. No key in the storage names this mailbox: its scope can only come from native.
    const stored: [string, string][] = [[theirs, "the other mailbox's refused letter"], ["ohmail.ui.reply:m1", "a reply under no owner's name"]];
    const { page, close } = await drawn({ ...CONFIG, language: "en" }, stored, {
      words: [[mine, "this mailbox's kept letter"], [session, "this mailbox's compose session"]],
      refused: [],
    });
    try {
      const now = await page.evaluate((keys) => keys.map((key) => localStorage.getItem(key)), [mine, theirs, "ohmail.ui.reply:m1"]);
      expect(now).toEqual(["this mailbox's kept letter", "the other mailbox's refused letter", null]);
      await expect(page.evaluate((key) => localStorage.getItem(key), session)).resolves.toBe("this mailbox's compose session");
      const asked = await page.evaluate(() => (window as unknown as { __native: { asked: { kind: string }[] } }).__native.asked);
      expect(asked.filter((a) => a.kind === "keep")).toEqual([]);
    } finally {
      await close();
    }
  }, 120_000);
});

function enrollmentFixture() {
  const value = "JBSW".repeat(4);
  const link = new URL("otpauth://totp/Fixture");
  link.searchParams.set("secret", value);
  return { secret: value, otpauthUrl: link.href };
}

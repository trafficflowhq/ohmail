/** @vitest-environment jsdom */
/**
 * THE FIRST FRAME IS THE PERSON'S FACE AND SCHEME.
 *
 * The window's stamps used to ride the app bundle, which the document loads as a MODULE script,
 * and module scripts are deferred: they ran after the document had parsed, one paint late.
 * Measured on the Omarchy guest against the released 0.19.1 AppImage (2026-09-17): the window
 * held #fafaf9 — the PAPER face's light canvas — for 278 ms before the mono face's own
 * canvas arrived, when that release selected Mono on Linux.
 *
 * Two properties are asked here, and each has a mutation that reddens it:
 *
 *  1. the head loads the stamp as a BLOCKING script — adding `type="module"`, `defer` or
 *     `async` to that tag puts the frame back;
 *  2. NOTHING paint-blocking reaches the mapping law or React — the import closure of
 *     `boot-stamp.ts` is walked here, so an import added to it or to anything it reaches is
 *     refused by name rather than discovered as a slow launch.
 */
import { readFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";

const at = (p: string): string => resolve(__dirname, p);
const read = (p: string): string => readFileSync(at(p), "utf8");

/** The `<script>` tags of the document head, in order, with their attributes. */
function headScripts(html: string): { src: string; attrs: string }[] {
  const head = /<head>([\s\S]*?)<\/head>/i.exec(html);
  expect(head, "index.html has no head").not.toBeNull();
  return [...head![1].matchAll(/<script([^>]*)>/gi)].map((m) => ({
    attrs: m[1],
    src: /\ssrc="([^"]+)"/.exec(m[1])?.[1] ?? "",
  }));
}

describe("the pre-paint stamp is a blocking script in the head", () => {
  it("the head loads boot-stamp.js with no module, defer or async attribute", () => {
    const scripts = headScripts(read("../index.html"));
    const stamp = scripts.filter((s) => s.src.endsWith("boot-stamp.js"));
    expect(stamp.length, "the head names exactly one boot-stamp.js").toBe(1);
    /* The three spellings that would defer it. Each is the mutation for this case. */
    expect(stamp[0].attrs).not.toMatch(/\stype="module"/);
    expect(stamp[0].attrs).not.toMatch(/\sdefer\b/);
    expect(stamp[0].attrs).not.toMatch(/\sasync\b/);
  });

  it("the app bundle is NOT in the head — the blocking script is the only one there", () => {
    /* Vite injects the entry module script into the head at build time; in the source document
       it sits in the body, and the stamp is the head's only script. A second blocking script
       here would be a second thing holding the paint. */
    const scripts = headScripts(read("../index.html"));
    expect(scripts.map((s) => s.src)).toEqual(["./boot-stamp.js"]);
    expect(read("../index.html")).toMatch(/<script type="module" src="\.\/src\/main\.tsx">/);
  });

  it("the stamp is no longer in main.tsx, which is the deferred half", () => {
    const main = read("../src/main.tsx");
    expect(main).not.toContain('localStorage.getItem("ohmail.theme")');
    expect(main).not.toContain("paintCachedOmarchyPalette");
    const stamp = read("../src/boot-stamp.ts");
    expect(stamp).toContain('localStorage.getItem("ohmail.theme")');
    expect(stamp).toContain("paintCachedOmarchyPalette()");
  });

  it("the policy admits it: a same-origin script, and no inline script anywhere", () => {
    /* An inline stamp is the usual shape and is not available here: `script-src 'self'` would
       need a hash kept in step with the file in BOTH policy homes. If somebody widens the
       policy to take an inline one, this case says so. */
    const html = read("../index.html");
    expect(html).toContain("script-src 'self';");
    /* Bounded at the directive's own `;` — `style-src` further along the same attribute
       carries 'unsafe-inline' legitimately, and an unbounded match reads it as this one's. */
    expect(html).not.toMatch(/script-src[^;"]*'unsafe-inline'/);
    const head = /<head>([\s\S]*?)<\/head>/i.exec(html)![1];
    expect(head).not.toMatch(/<script(?![^>]*\ssrc=)[^>]*>[\s\S]*?<\/script>/i);
  });
});

/* ── the split: what the blocking path may reach ─────────────────────────────────────── */

/** Resolve one import specifier to a file in this repository, or null for a bare package. */
function resolveImport(fromFile: string, spec: string): string | null {
  if (!spec.startsWith(".")) return null; // a bare package: classified by name, not walked
  const base = resolve(dirname(fromFile), spec);
  for (const candidate of [
    base.replace(/\.js$/, ".ts"),
    base.replace(/\.js$/, ".tsx"),
    base,
    `${base}.ts`,
    `${base}.tsx`,
  ]) {
    if (existsSync(candidate) && !candidate.endsWith("/")) return candidate;
  }
  return null;
}

/** Every module the given entry reaches statically, plus every bare package it names. */
function importClosure(entry: string): { files: Set<string>; packages: Set<string> } {
  const files = new Set<string>();
  const packages = new Set<string>();
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (files.has(file)) continue;
    files.add(file);
    const src = readFileSync(file, "utf8");
    const specs = [
      ...src.matchAll(/^\s*import\s[^'"]*from\s*["']([^"']+)["']/gm),
      ...src.matchAll(/^\s*import\s*["']([^"']+)["']/gm),
      ...src.matchAll(/^\s*export\s[^'"]*from\s*["']([^"']+)["']/gm),
    ].map((m) => m[1]);
    for (const spec of specs) {
      const resolved = resolveImport(file, spec);
      if (resolved === null) packages.add(spec.replace(/^(@[^/]+\/[^/]+|[^@/][^/]*).*$/, "$1"));
      else queue.push(resolved);
    }
  }
  return { files, packages };
}

describe("the mapping law and React are not in the paint-blocking path", () => {
  const closure = importClosure(at("../src/boot-stamp.ts"));

  it("the closure is real — the stamp reaches the paint half and the rule builder", () => {
    /* The positive control: a walk that resolved nothing would pass every refusal below. */
    const reached = [...closure.files].map((f) => f.replace(/^.*\/(apps|packages)\//, "$1/"));
    expect(reached).toContain("apps/desktop/src/omarchy-paint.ts");
    expect(reached).toContain("packages/tokens/omarchy/rule.ts");
    expect(closure.files.size).toBeGreaterThanOrEqual(3);
  });

  it("nothing in it reaches the mapping law", () => {
    for (const file of closure.files) {
      expect(file, "the palette law is paint-blocking").not.toMatch(/omarchy\/(map|mapping)\./);
    }
    /* …and the feed module itself, which is what imports the law. */
    expect([...closure.files].some((f) => f.endsWith("/src/omarchy.ts"))).toBe(false);
  });

  it("nothing in it imports a package at all — no React, no framework", () => {
    expect([...closure.packages].sort()).toEqual([]);
  });

  it("the feed half DOES reach the law, so the split is a split and not a deletion", () => {
    const feed = importClosure(at("../src/omarchy.ts"));
    expect([...feed.files].some((f) => /omarchy\/map\.ts$/.test(f))).toBe(true);
  });
});

/* THE FRAME'S THREE STAMPS, WRITTEN OUT. The window's stamp may import no package, so it carries its own copy of
   `@ohmail/app/frame/boot`; run as the head runs it, it says what the frame will at each window, either side of 700 too. */
vi.mock("../src/text-zoom.js", async () => {
  const real = await vi.importActual<typeof import("../src/text-zoom.js")>("../src/text-zoom.js");
  return { ...real, applyDesktopTextSize: async () => undefined };
});
vi.mock("../src/omarchy-paint.js", async () => {
  const real = await vi.importActual<typeof import("../src/omarchy-paint.js")>("../src/omarchy-paint.js");
  return { ...real, paintCachedOmarchyPalette: () => undefined };
});

describe("the window's stamp says the frame's scheme, device and pointer", () => {
  const WINDOWS = [
    { width: 390, coarse: true, device: "phone" }, { width: 669, coarse: true, device: "phone" },
    { width: 699, coarse: false, device: "phone" }, { width: 700, coarse: false, device: "fold" },
    { width: 719, coarse: true, device: "fold" },
    { width: 840, coarse: false, device: "fold" }, { width: 841, coarse: true, device: "fold" },
    { width: 1024, coarse: false, device: "fold" }, { width: 1025, coarse: false, device: "desktop" },
    { width: 1440, coarse: false, device: "desktop" },
  ] as const;
  for (const w of WINDOWS) {
    for (const dark of [false, true]) {
      it(`at ${w.width} wide, ${dark ? "dark" : "light"}`, async () => {
        const root = document.documentElement;
        for (const n of ["data-scheme", "data-device", "data-touch", "data-theme"]) root.removeAttribute(n);
        Object.defineProperty(window, "innerWidth", { value: w.width, configurable: true });
        window.matchMedia = ((q: string) => ({ matches: q === "(pointer: coarse)" ? w.coarse : q === "(prefers-color-scheme: dark)" ? dark : false })) as never;
        const { stampFrameAttributes } = await import("../../../packages/app/src/frame/boot-stamp.js");
        stampFrameAttributes(document, window);
        const packaged = ["data-scheme", "data-device", "data-touch"].map((n) => root.getAttribute(n));
        for (const n of ["data-scheme", "data-device", "data-touch"]) root.removeAttribute(n);
        vi.resetModules();
        await import("../src/boot-stamp.js");
        const own = ["data-scheme", "data-device", "data-touch"].map((n) => root.getAttribute(n));
        expect(own).toEqual(packaged);
        expect(own).toEqual([dark ? "dark" : "light", w.device, w.coarse ? "1" : "0"]);
      });
    }
  }
});

it("uses paper at a fresh Linux launch and honours a saved Mono choice before paint", async () => {
  const platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
  try {
    delete document.documentElement.dataset.face;
    vi.resetModules();
    await import("../src/boot-stamp.js");
    expect(document.documentElement.dataset.face).toBeUndefined();
    localStorage.setItem("ohmail.face", "mono");
    vi.resetModules();
    await import("../src/boot-stamp.js");
    expect(document.documentElement.dataset.face).toBe("mono");
  } finally {
    localStorage.removeItem("ohmail.face");
    delete document.documentElement.dataset.face;
    platform.mockRestore();
  }
});

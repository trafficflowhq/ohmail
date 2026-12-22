/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as React from "react";
import { createRoot, hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import messages from "../messages/en.json";
import DOMPurify from "dompurify";
import { OhmailEngine, type EngineAdapter } from "@ohmail/client-engine";
import { frameIdentity, MessageBody, previewBlockNotice } from "../../../packages/letter-body/src/MessageBody";
import {
  forgetMailDocs, mailDocCacheFor, MAIL_DOC_ENTRIES_MAX, type MailDocInputs,
} from "../../../packages/letter-body/src/mail-doc-cache";
import { EngineProvider } from "../app/shell/engine";
import { registerSyncGate, type SyncGate, type SyncIdentity } from "@ohmail/app-logic/session/sync-scheduler";

/**
 * THE SANITIZED DOCUMENT IS KEPT PER ENGINE, AND SERVED ONLY FOR THE INPUTS IT WAS MADE FROM
 * (`mail-doc-cache.ts`). A switch into News re-sanitized every card's body; a revisit now reads the
 * document back. What a keep must never do is serve a document past a change that alters it — the
 * reader's consent, the pixel switch, the letter's own pictures, the theme — or serve one account's
 * document to another, or hand out proxied picture addresses once the window may no longer read
 * the account. Sanitize passes are counted at DOMPurify, which every pass goes through.
 *
 * Mutations watched red: key on the `imageProxy` prop instead of the consent-gated proxy (the
 * withdrawn-consent rows); drop `loadPixels` from the key (the pixel row); a module map keyed by
 * message id (the two-engine row); serve a proxied entry without asking the gate (the gate row);
 * the frame built in the first render with no hydration guard (the hydration row).
 */
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = React.createElement;
const act = (React as unknown as { act: (cb: () => Promise<void> | void) => Promise<void> }).act;

const inertAdapter = (): EngineAdapter =>
  ({
    sync: async () => ({
      changes: { creates: [], updates: [], moves: [], deletes: [] },
      cursor: "AA", hasMore: false, serverTime: new Date().toISOString(),
    }),
    mutate: async () => ({ changes: [], seq: null }),
    fetchBody: async () => null,
  }) as unknown as EngineAdapter;

const PICTURE = "https://pics.example/a.png";
const PIXEL = "https://track.example/open.gif";
/** A designed mail (a 600px canvas keeps it in its frame), one picture and one beacon. */
const DESIGNED = (n = 1): string =>
  `<table width="600" cellpadding="0"><tr><td><h1>Issue ${n}</h1>` +
  `<img src="${PICTURE}" width="200" height="100" alt="a"><p>The letter's copy.</p>` +
  `<img src="${PIXEL}" width="1" height="1"></td></tr></table>`;

const proxyFor = (mid: string) => (u: string): string =>
  `${window.location.origin}/api/img?mid=${mid}&u=${encodeURIComponent(u)}`;

let roots: Root[] = [];
/** Every DOMPurify pass, counted; a sanitize pass is at least one. */
let sanitize: { mock: { calls: unknown[][] } };

beforeEach(() => {
  sanitize = vi.spyOn(DOMPurify, "sanitize");
  Object.defineProperty(window, "matchMedia", {
    configurable: true, writable: true,
    value: (q: string) => ({ matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, onchange: null, dispatchEvent: () => false }),
  });
});

afterEach(async () => {
  for (const r of roots) await act(() => r.unmount());
  roots = [];
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  forgetMailDocs();
});

type BodyProps = React.ComponentProps<typeof MessageBody>;

/** Mount one body under `engine` (or none), return its frame's document and the passes it cost. */
async function show(engine: OhmailEngine | null, props: BodyProps): Promise<{ doc: string; height: string; passes: number; host: HTMLElement }> {
  const before = sanitize.mock.calls.length;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push(root);
  const body = h(MessageBody, props);
  await act(async () => {
    root.render(h(NextIntlClientProvider, {
      locale: "en", messages: messages as never, timeZone: "UTC",
      children: engine ? h(EngineProvider, { demo: false, engine, children: body }) : body,
    }));
  });
  const doc = host.querySelector("iframe")?.getAttribute("srcdoc") ?? "";
  const height = host.querySelector("iframe")?.style.height ?? "";
  const passes = sanitize.mock.calls.length - before;
  await act(() => root.unmount());
  roots = roots.filter((r) => r !== root);
  host.remove();
  return { doc, height, passes, host };
}

const base = (over: Partial<BodyProps> = {}): BodyProps => ({
  messageId: "m1", text: "The letter's copy.", html: DESIGNED(), remoteLoaded: false,
  imageProxy: proxyFor("m1"), loadTrackingPixels: false, owner: null, ...over,
});

describe("a body shown again is read back, not sanitized again", () => {
  it("a remount with equal inputs runs no sanitize pass, and draws the same document", async () => {
    const engine = new OhmailEngine({ adapter: inertAdapter() });
    const first = await show(engine, base());
    expect(first.passes, "positive control: the first mount must sanitize, or no zero below reads").toBeGreaterThan(0);
    expect(first.doc).toContain("Issue 1");
    const again = await show(engine, base());
    expect(again.passes, "a revisit sanitized the body again").toBe(0);
    expect(again.doc).toBe(first.doc);
  });

  it("scrolling back past evicted stream frames restores the fitted height on remount", async () => {
    const engine = new OhmailEngine({ adapter: inertAdapter() });
    const cache = mailDocCacheFor(engine);
    // The stream sheds each card off screen. Supply the measurement a browser would write.
    const first = await show(engine, base());
    const key = frameIdentity(first.doc);
    cache.setFit(key, { width: 600, height: "843px" });
    for (let i = 2; i <= 26; i++) {
      const card = await show(engine, base({ messageId: String(i), html: DESIGNED(i) }));
      cache.setFit(frameIdentity(card.doc), { width: 600, height: "500px" });
    }
    const back = await show(engine, base());
    expect(back.passes).toBeGreaterThan(0);
    expect(back.height).toBe("843px");
    for (let i = 26; i < 200; i++) cache.setFit(`card-${i}`, { width: 600, height: "500px" });
    expect(cache.fitOf(key)?.height).toBe("843px");
    cache.setFit("next", { width: 600, height: "500px" });
    expect(cache.fitOf(key)).toBeUndefined();

    // A shorter reversal keeps the notices even after large frame documents would be evicted.
    const notice = (i: number, locale = "en", extra = "") =>
      previewBlockNotice(DESIGNED(i) + "x".repeat(32_000) + extra, { engine, messageId: String(i), locale });
    const originalNotice = notice(0);
    expect(originalNotice?.kind).toBe("pixel");
    for (let i = 1; i < 10; i++) notice(i);
    const passes = sanitize.mock.calls.length;
    expect(passes).toBeGreaterThan(0);
    expect(notice(0)).toEqual(originalNotice);
    expect(sanitize.mock.calls).toHaveLength(passes);
    notice(0, "de");
    notice(0, "en", "changed");
    expect(sanitize.mock.calls.length).toBeGreaterThanOrEqual(passes + 2);
  });

  it("returning to News after Receipts runs no sanitizer passes for light cards", async () => {
    const engine = new OhmailEngine({ adapter: inertAdapter() });
    async function visit(stream: "news" | "receipts") {
      let passes = 0;
      for (let i = 0; i < 12; i++) {
        const card = await show(engine, base({ messageId: `${stream}-${i}`, html: DESIGNED(i) }));
        passes += card.passes;
      }
      return passes;
    }
    expect(await visit("news")).toBeGreaterThan(0);
    expect(await visit("receipts")).toBeGreaterThan(0);
    expect(await visit("news")).toBe(0);
  });

  it("each input that changes the document is a new document", async () => {
    const engine = new OhmailEngine({ adapter: inertAdapter() });
    // Held picture bytes belong to the live frame and never enter a cached document.
    const first = await show(engine, base());
    expect(first.passes).toBeGreaterThan(0);
    const bytes = "data:image/png;base64,AA==";
    const held = await show(engine, base({ resolvedRemoteImages: new Map([[PICTURE, bytes]]) }));
    expect(held.passes).toBe(0);
    expect(held.doc).toBe(first.doc);
    expect(held.doc).not.toContain(bytes);

    const changes: [string, Partial<BodyProps>][] = [
      ["the html", { html: DESIGNED(2) }],
      ["the reader's consent", { remoteLoaded: true }],
      ["the pixel switch", { remoteLoaded: true, loadTrackingPixels: true }],
      ["the letter's own pictures", { cidImages: new Map([["p@x", "data:image/png;base64,AA=="]]) }],
      ["the text part", { text: "" }],
    ];
    for (const [what, over] of changes) {
      const r = await show(engine, base(over));
      expect(r.passes, `${what} changed and the kept document was served`).toBeGreaterThan(0);
    }
  });

  it("a letter naming no embedded part is not drawn again as the reader starts or stops asking for parts", async () => {
    const engine = new OhmailEngine({ adapter: inertAdapter() });
    /* Parts asked for and not arrived yet. */
    const asking = { look: "reader" as const, onCidImages: () => new Promise<void>(() => {}) };
    const first = await show(engine, base(asking));
    expect(first.passes, "positive control: the first mount must sanitize").toBeGreaterThan(0);
    /* A key lands on the letter and leaves it: it previews, asking for no part, then asks again. */
    expect((await show(engine, base({ look: "reader" }))).passes, "the preview drew the letter again").toBe(0);
    expect((await show(engine, base(asking))).passes, "asking again drew the letter again").toBe(0);
    /* A letter that names one does change: its waiting picture is drawn as waiting only while parts are asked for. */
    const cited = DESIGNED().replace(PICTURE, "cid:p@x");
    const waits = await show(engine, base({ ...asking, html: cited }));
    const plain = await show(engine, base({ look: "reader", html: cited }));
    expect(waits.doc).toContain('data-ohmail-embedded="pending"');
    expect(plain.passes, "a letter naming a part was served past a change that alters it").toBeGreaterThan(0);
    expect(plain.doc).not.toContain('data-ohmail-embedded="pending"');
  });

  it("withdrawn consent and a pixel switch turned off draw no proxied picture and no beacon", async () => {
    const engine = new OhmailEngine({ adapter: inertAdapter() });
    const auto = await show(engine, base({ remoteLoaded: true, loadTrackingPixels: true }));
    expect(auto.doc, "control: under auto with pixels on, the picture rides the proxy").toContain("/api/img?mid=m1");
    expect(auto.doc, "control: …and so does the beacon").toContain(encodeURIComponent(PIXEL));
    // The account goes back to asking: the same message, the same proxy prop, no consent.
    const manual = await show(engine, base({ remoteLoaded: false, loadTrackingPixels: true }));
    expect(manual.doc, "a document minted under consent was served after it was withdrawn").not.toContain("/api/img?");
    // Pictures on, the pixel switch off.
    const noPixels = await show(engine, base({ remoteLoaded: true, loadTrackingPixels: false }));
    expect(noPixels.doc).toContain(encodeURIComponent(PICTURE));
    expect(noPixels.doc, "the beacon rode a document kept from when pixels were allowed").not.toContain(encodeURIComponent(PIXEL));
  });
});

describe("the documents are one engine's", () => {
  it("two engines holding the same message id each draw their own document", async () => {
    const a = new OhmailEngine({ adapter: inertAdapter() });
    const b = new OhmailEngine({ adapter: inertAdapter() });
    const inA = await show(a, base({ html: DESIGNED(1) }));
    const inB = await show(b, base({ html: DESIGNED(7) }));
    expect(inA.doc).toContain("Issue 1");
    expect(inB.doc, "the second engine was served the first engine's document").toContain("Issue 7");
    expect(inB.doc).not.toContain("Issue 1");
    expect(inB.passes, "the second engine's body was never sanitized").toBeGreaterThan(0);
    // …and each still reads its own back.
    expect((await show(a, base({ html: DESIGNED(1) }))).passes).toBe(0);
    expect((await show(b, base({ html: DESIGNED(7) }))).passes).toBe(0);
  });

  it("a body replaced under the same id is a miss, and the new document stands", async () => {
    const engine = new OhmailEngine({ adapter: inertAdapter() });
    await show(engine, base({ html: DESIGNED(1) }));
    const replaced = await show(engine, base({ html: DESIGNED(3) }));
    expect(replaced.passes).toBeGreaterThan(0);
    expect(replaced.doc).toContain("Issue 3");
    expect((await show(engine, base({ html: DESIGNED(3) }))).passes).toBe(0);
  });

  it("no message id and no engine never hit", async () => {
    const engine = new OhmailEngine({ adapter: inertAdapter() });
    await show(engine, base({ messageId: undefined }));
    expect((await show(engine, base({ messageId: undefined }))).passes, "an unnamed body was served from the keep").toBeGreaterThan(0);
    await show(null, base());
    expect((await show(null, base())).passes, "a bare mount kept a document").toBeGreaterThan(0);
  });

  it("a sign-out forgets every engine's documents, and a clear forgets one engine's", async () => {
    const engine = new OhmailEngine({ adapter: inertAdapter() });
    await show(engine, base());
    forgetMailDocs();
    expect((await show(engine, base())).passes, "a document outlived the sign-out").toBeGreaterThan(0);
    mailDocCacheFor(engine).clear();
    expect((await show(engine, base())).passes, "a document outlived the clear").toBeGreaterThan(0);
  });
});

describe("the keep itself", () => {
  const inputs = (over: Partial<MailDocInputs> = {}): MailDocInputs => ({
    messageId: "m1", html: "<p>x</p>", proxied: false, imgSource: null, cidImages: undefined,
    loadPixels: false, hasText: true, darkWanted: false, forward: false, askInPage: false, ...over,
  });

  it("a proxied document is served only while the window may read the account", () => {
    const engine = new OhmailEngine({ adapter: inertAdapter() });
    let identity: SyncIdentity = "holds";
    registerSyncGate(engine, { identity: () => identity } as unknown as SyncGate);
    const cache = mailDocCacheFor<string>(engine);
    cache.write(inputs({ proxied: true }), "proxied doc", 10);
    cache.write(inputs(), "plain doc", 10);
    expect(cache.read(inputs({ proxied: true }))?.value).toBe("proxied doc");
    identity = "revoked";
    expect(cache.read(inputs({ proxied: true })), "a proxied document was served past the gate").toBeUndefined();
    expect(cache.read(inputs())?.value, "a document with no proxied address is the account's own text").toBe("plain doc");
    cache.write(inputs({ proxied: true, html: "<p>y</p>" }), "minted past the gate", 10);
    identity = "holds";
    expect(cache.read(inputs({ proxied: true, html: "<p>y</p>" })), "a document made past the gate was kept").toBeUndefined();
  });

  it("leaves no sanitizer references to the last closed document", async () => {
    const engine = new OhmailEngine({ adapter: inertAdapter() });
    await show(engine, base({ html: DESIGNED() + '<p data-forged="discard">Orchard</p>' }));
    expect(DOMPurify.removed.length).toBe(0);
  });

  it("keeps only a few recent documents on the heap after two hundred opens", async () => {
    const { queryObjects } = await import("node:v8");
    class RenderedLetter {
      html = "a".repeat(32_000);
    }
    const engine = new OhmailEngine({ adapter: inertAdapter() });
    const cache = mailDocCacheFor<RenderedLetter>(engine);
    for (let i = 0; i < 200; i++) {
      const doc = new RenderedLetter();
      cache.write(inputs({ messageId: String(i), html: doc.html }), doc, doc.html.length);
    }
    expect(queryObjects(RenderedLetter, { format: "count" })).toBeLessThanOrEqual(6);
    expect(cache.size).toBeLessThanOrEqual(6);
    expect(cache.read(inputs({ messageId: "199", html: "a".repeat(32_000) }))).toBeDefined();
  });

  it("keeps both streams' fitted cards while charging their sources and documents together", () => {
    const engine = new OhmailEngine({ adapter: inertAdapter() });
    const cache = mailDocCacheFor<string>(engine);
    const size = 32 * 1024;
    const card = (i: number) => inputs({
      messageId: String(i), html: String(i).padEnd(size, "x"), fitDesign: true, reader: false,
    });
    const keep = (i: number) => cache.write(card(i), String(i).padEnd(size), size);
    for (let i = 0; i < 10; i++) keep(i);
    for (let i = 0; i < 10; i++) expect(cache.read(card(i))?.value.trimEnd()).toBe(String(i));
    for (let i = 10; i < 17; i++) keep(i);
    expect(cache.read(card(0))).toBeUndefined();
    expect(cache.read(card(1))).toBeDefined();
    expect(cache.size).toBe(16);
  });

  it("charges one source and both layouts when a stream card crosses a width threshold", () => {
    const engine = new OhmailEngine({ adapter: inertAdapter() });
    const cache = mailDocCacheFor<string>(engine);
    const size = 64 * 1024;
    const card = (i: number, frameWidth: number) => inputs({
      messageId: String(i), html: String(i).padEnd(size), fitDesign: true, reader: false, frameWidth,
    });
    const keep = (i: number, width: number) =>
      cache.write(card(i, width), String(width).padEnd(size), size, {
        width, breaks: [{ px: 480, strict: false }],
      });
    for (let i = 0; i < 5; i++) {
      keep(i, 400);
      keep(i, 600);
    }
    expect(cache.read(card(0, 400))?.value.trimEnd()).toBe("400");
    expect(cache.read(card(0, 600))?.value.trimEnd()).toBe("600");
    keep(5, 400);
    expect(cache.read(card(1, 400))).toBeUndefined();
    expect(cache.read(card(1, 600))?.value.trimEnd()).toBe("600");
    expect(cache.size).toBe(10);
  });

  it("caps the retained characters of heavy newsletters", () => {
    const engine = new OhmailEngine({ adapter: inertAdapter() });
    const cache = mailDocCacheFor<string>(engine);
    for (let i = 0; i < 200; i++) cache.write(inputs({ messageId: String(i) }), "letter", 512 * 1024);
    expect(cache.size).toBe(2);
  });

  it("the theme and a forward's subject are keys, and the keep is bounded", () => {
    const engine = new OhmailEngine({ adapter: inertAdapter() });
    const cache = mailDocCacheFor<string>(engine);
    cache.write(inputs(), "light", 10);
    expect(cache.read(inputs({ darkWanted: true })), "a light document was served to a dark theme").toBeUndefined();
    expect(cache.read(inputs({ forward: true })), "a reply's fold was served to a forward").toBeUndefined();
    expect(cache.read(inputs({ askInPage: true })), "a frame keeping marked addresses was served to a page that asks").toBeUndefined();
    for (let i = 0; i < MAIL_DOC_ENTRIES_MAX + 20; i += 1) cache.write(inputs({ messageId: `n${i}` }), "x", 1);
    expect(cache.size).toBe(MAIL_DOC_ENTRIES_MAX);
    expect(cache.read(inputs()), "the oldest entry outlived the bound").toBeUndefined();
  });

  it("a document serves frame widths in the band it was resolved for, and no other", () => {
    const engine = new OhmailEngine({ adapter: inertAdapter() });
    const cache = mailDocCacheFor<string>(engine);
    cache.write(inputs({ frameWidth: 572 }), "wide", 10, { width: 572, breaks: [{ px: 480, strict: false }] });
    expect(cache.read(inputs({ frameWidth: 560 }))?.value).toBe("wide");
    expect(cache.read(inputs({ frameWidth: 900 }))?.value).toBe("wide");
    expect(cache.read(inputs({ frameWidth: 400 })), "a document resolved for a wide frame was served to a narrow one").toBeUndefined();
    cache.write(inputs({ frameWidth: 400 }), "narrow", 10, { width: 400, breaks: [{ px: 480, strict: false }] });
    expect(cache.read(inputs({ frameWidth: 410 }))?.value).toBe("narrow");
    expect(cache.read(inputs({ frameWidth: 560 }))?.value).toBe("wide");
    expect(cache.read(inputs())?.value).toBe("narrow");
    cache.write(inputs({ html: "<p>new</p>", frameWidth: 400 }), "new narrow", 10,
      { width: 400, breaks: [{ px: 480, strict: false }] });
    expect(cache.read(inputs({ frameWidth: 560 }))).toBeUndefined();
    expect(cache.read(inputs({ html: "<p>new</p>", frameWidth: 410 }))?.value).toBe("new narrow");
    // A letter with no width threshold is one document at every width.
    cache.write(inputs({ messageId: "flat", frameWidth: 572 }), "flat", 10, { width: 572, breaks: [] });
    expect(cache.read(inputs({ messageId: "flat", frameWidth: 343 }))?.value).toBe("flat");
  });
});

describe("the server render and the hydration agree", () => {
  it("the server draws the text, the hydration matches it, and the frame follows", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const props = base({ messageId: undefined });
    // The server's half: no sanitizer is asked for a frame, the text part stands in.
    const html = renderToString(h(MessageBody, props));
    expect(html).toContain("The letter&#x27;s copy.");
    expect(html).not.toContain("<iframe");
    const host = document.createElement("div");
    host.innerHTML = html;
    document.body.append(host);
    let root: Root | null = null;
    await act(async () => { root = hydrateRoot(host, h(MessageBody, props)); });
    roots.push(root!);
    const mismatch = errors.mock.calls.filter((c) => /hydrat|did not match|server/i.test(String(c[0])));
    expect(mismatch, "the first client render did not match the server's").toEqual([]);
    expect(host.querySelector("iframe"), "the frame never followed the hydration").not.toBeNull();
  });
});

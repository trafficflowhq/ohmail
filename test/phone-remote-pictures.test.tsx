/** @vitest-environment jsdom */
/**
 * A LETTER'S REMOTE PICTURES ON THE PHONE'S PAGE. On a phone paired to a server, a held sender's picture is asked
 * for nowhere when the letter opens; the Show images press is stored through the page's one transport, and only then
 * does the server's own proxy (`GET /img`, its gate) hand the bytes back as a `data:` picture. On the phone's own
 * engine there is no server whose gate could stand in front of a fetch, so the page has no picture door at all.
 */
import { afterEach, describe, expect, it } from "vitest";
import { loadLetterFrames } from "./support/letter-frame.js";
import * as React from "react";
import { act, cleanup, render } from "@testing-library/react";
import { COPY, MessageBody } from "../packages/letter-body/src/MessageBody";
import { autoLoadsImages, useRemoteImages } from "@ohmail/app-logic/reader/remote-images";
import { NONE, type DeviceNotifications, type HostContract } from "@ohmail/app/host";
import type { ShellSetting } from "../apps/mobile/src/shell/bridge-kinds";
import { phoneHost, type PhoneSupplies } from "../apps/mobile/web/src/host";

const h = React.createElement;

const PICTURE = "https://images.newsletter.example/hero.png";
const PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const PNG = `data:image/png;base64,${PNG_B64}`;
const HELD = { id: "22222222-2222-4222-8222-222222222222", folder: "ohmail/Screened" };
const ONE_PICTURE = `<table width="600"><tr><td><p>hello</p><img src="${PICTURE}" width="600" height="200"></td></tr></table>`;

/** The server behind the page's transport: `/img` serves a letter only once its press is stored. */
function serverBehindTheBridge() {
  const asked: string[] = [];
  const pressed = new Set<string>();
  const mailFetch = async (path: string, init?: RequestInit): Promise<Response> => {
    const method = (init?.method ?? "GET").toUpperCase();
    asked.push(`${method} ${path}`);
    const press = /^\/messages\/([^/?]+)\/load-remote$/.exec(path);
    if (method === "POST" && press) {
      pressed.add(decodeURIComponent(press[1]!));
      return Response.json({ remoteContent: "loaded" });
    }
    const img = new URL(path, "https://page.invalid");
    if (method === "GET" && img.pathname === "/img") {
      if (!pressed.has(img.searchParams.get("mid") ?? "")) return Response.json({ error: { message: "not loaded" } }, { status: 403 });
      return new Response(Uint8Array.from(atob(PNG_B64), (c) => c.charCodeAt(0)), { headers: { "content-type": "image/png" } });
    }
    return Response.json({}, { status: 404 });
  };
  return { asked, mailFetch };
}

function hostOn(setting: ShellSetting, mailFetch: PhoneSupplies["mailFetch"]): HostContract {
  const named = <T,>(name: string) => ({ named: name }) as unknown as T;
  return phoneHost(named("engine"), {
    setting, scope: "p0123456789abcdef0123456789abcdef", accountId: "acct-1", build: { version: null, commit: null },
  }, {
    signOut: named("signOut"), notifications: named<DeviceNotifications>("notifications"), mailFetch,
    frame: {
      places: named("places"), stages: named("stages"), reader: named("reader"), above: named("above"), overs: named("overs"),
      address: named("address"), window: named("window"), appearance: named("appearance"), recover: named("recover"), calendar: NONE,
    },
    signals: {
      linkIn: named("linkIn"), posture: named("posture"), insets: named("insets"), keyboard: named("keyboard"),
      back: named("back"), wake: named("wake"),
    },
  });
}

function Pane({ wire, notices }: { wire: Exclude<HostContract["wires"]["images"], typeof NONE>; notices: (string | null)[] }) {
  const real = useRemoteImages({ onFailed: () => {}, mode: "auto", loadPixels: false, wire });
  const onRemoteImages = React.useCallback((urls: string[]) => real?.needRemote(HELD.id, urls), [real]);
  return h(MessageBody, {
    owner: null,
    messageId: HELD.id, text: "plain", html: ONE_PICTURE,
    remoteLoaded: autoLoadsImages(real, HELD) || (real?.consented(HELD.id) ?? false),
    imageProxy: real ? real.proxyFor(HELD.id) : null,
    onLoadRemote: real && !autoLoadsImages(real, HELD) ? () => real.consent(HELD.id) : undefined,
    loadTrackingPixels: false,
    resolvedRemoteImages: real?.resolvedFor(HELD.id),
    onRemoteImages,
    onNotice: (n: { caption: string } | null) => { notices.push(n?.caption ?? null); },
  });
}

afterEach(() => cleanup());

async function rounds(n: number): Promise<void> {
  for (let i = 0; i < n; i += 1) {
    await act(async () => { await new Promise((r) => setTimeout(r, 2)); });
    await act(async () => { for (let j = 0; j < 12; j += 1) await Promise.resolve(); });
  }
}

describe("a held letter's pictures on the phone's page", () => {
  for (const setting of ["managed", "selfHosted", "desktopHost"] as const) {
    it(`${setting}: nothing on open; the press is stored through the bridge, then the server's proxy draws it`, async () => {
      const server = serverBehindTheBridge();
      const wire = hostOn(setting, server.mailFetch).wires.images;
      if (wire === NONE) throw new Error("a paired phone has no picture door");
      const notices: (string | null)[] = [];
      loadLetterFrames();
      const { container: mounted } = render(h(Pane, { wire, notices }));
      await rounds(3);
      expect(server.asked, "a held sender's picture was asked for on open").toEqual([]);
      expect(notices.at(-1)).toBe(COPY.imagesCaption);
      const show = [...mounted.querySelectorAll("button")].find((b) => b.textContent === COPY.show);
      expect(show, "the held letter offers no Show images").toBeTruthy();
      await act(async () => { show!.click(); });
      await rounds(6);
      expect(server.asked).toEqual([
        `POST /messages/${HELD.id}/load-remote`,
        `GET /img?mid=${HELD.id}&u=${encodeURIComponent(PICTURE)}`,
      ]);
      const drawn = [...mounted.querySelector("iframe")!.contentDocument!.images].filter((i) => i.getAttribute("src") === PNG).length;
      expect(drawn, "the picture never reached the frame").toBe(1);
    });
  }

  it("standalone: the page has no picture door, so nothing of a letter's pictures can be asked for", () => {
    const server = serverBehindTheBridge();
    const host = hostOn("standalone", server.mailFetch);
    expect(host.wires.images).toBe(NONE);
    expect(host.capabilities.imagesFrom).toBe(NONE);
    expect(server.asked).toEqual([]);
  });
});

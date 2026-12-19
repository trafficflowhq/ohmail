import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { resolve, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { now, world } from "./world.mjs";

// Serve only the window build. No imports of the web shell or the source catalogues.
export function desktopBridge(measure = false) {
  const encode = (value) => new TextEncoder().encode(JSON.stringify(value));
  window.__TAURI_INTERNALS__ = {
    transformCallback: () => 1,
    async invoke(command, payload) {
      if (measure && command === "ui_vitals") window.listUsable = payload.reported.listUsableMs;
      if (command === "engine_status")
        return {
          state: "serving",
          noticeSession: 1,
          noticeDocument: 1,
          mode: "cloud",
          address: location.origin,
          mailboxId: "workshop",
          accountId: "studio",
          credentialState: "ready",
        };
      if (command !== "engine_request") return null;
      if (payload.url.startsWith("/cloud/session/wait")) return new Promise(() => {});
      const answer = await window.answer(payload.url, payload.body);
      const meta = encode({
        status: answer.status,
        statusText: answer.status === 200 ? "OK" : "Unavailable",
        h: [["content-type", "application/json"]],
      });
      const data = encode(answer.json);
      const bytes = new Uint8Array(4 + meta.length + data.length);
      new DataView(bytes.buffer).setUint32(0, meta.length);
      bytes.set(meta, 4);
      bytes.set(data, 4 + meta.length);
      return bytes.buffer;
    },
  };
}

async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
}
export async function start(surface, root = ".", environment = process.env) {
  if (surface === "desktop") return { origin: "http://localhost", close() {} };
  const api = createServer((request, response) => {
    const data = world("en", false, environment.OHCAL_VIEWS === "mail-patterns")(request.url);
    response.writeHead(data ? 200 : 404, { "content-type": "application/json" });
    response.end(JSON.stringify(data ?? {}));
  });
  const apiPort = await listen(api);
  const reservation = createServer();
  const port = await listen(reservation);
  reservation.close();
  const origin = "http://localhost:" + port;
  const child = spawn(
    process.execPath,
    [resolve("node_modules/next/dist/bin/next"), "start", "-p", String(port), "-H", "localhost"],
    {
      cwd: resolve(root, "apps/webapp"),
      stdio: "ignore",
      env: {
        ...environment,
        OHMAIL_FLAVOR: "selfhost",
        OHMAIL_INTERNAL_API_ORIGIN: "http://127.0.0.1:" + apiPort,
      },
    },
  );
  function close() {
    child.kill();
    api.close();
    api.closeAllConnections();
  }
  for (let i = 0; i < 150 && child.exitCode === null; i++) {
    if (
      await fetch(origin + "/login").then(
        (r) => r.ok,
        () => false,
      )
    )
      return { origin, close };
    await delay(200);
  }
  close();
  throw Error("The built web application did not start");
}

export async function openPage(browser, { origin, surface, width, language, fixedTime = true }, state) {
  const phone = width <= 412;
  const page = await browser.newPage({
    viewport: { width, height: phone ? 844 : 768 },
    hasTouch: phone,
    isMobile: phone,
    reducedMotion: "reduce",
    timezoneId: "UTC",
    locale: language,
    serviceWorkers: "block",
  });
  page.setDefaultTimeout(4000);
  if (state.startsWith("calendar-")) await page.clock.install({ time: now });
  // Timing runs need native Performance entries, which the fixed clock stubs out.
  else if (fixedTime) await page.clock.setFixedTime(now);
  const desktop = surface === "desktop";
  // The desktop reads storage before mounting. The web server reads the cookie
  // before rendering the initial document, including signed-out pages.
  if (desktop) await page.addInitScript((locale) => localStorage.setItem("ohmail.locale", locale), language);
  else await page.context().addCookies([{ url: origin, name: "ohmail.locale", value: language }]);
  const signedOut = state === "signin";
  const model = world(language, state === "empty", state === "calendar-preview");
  const unknown = new Set();
  function answer(path, body) {
    const json = signedOut && path.startsWith("/auth/session") ? null : model(path, body);
    if (state === "calendar-read" && path.split("?")[0] === "/sync") {
      json.changes.creates = json.changes.creates.filter((row) => row.type !== "calendar_event");
    }
    if (json === undefined) unknown.add(path.split("?")[0]);
    return json
      ? { status: 200, json }
      : { status: signedOut ? 401 : 404, json: { error: { code: "not_found" } } };
  }
  if (desktop && !signedOut) {
    await page.exposeFunction("answer", answer);
    await page.addInitScript(desktopBridge);
  } else if (!desktop && !signedOut) {
    await page.context().addCookies(
      ["session", "csrf", "resume", "owner"].map((name) => ({
        // Playwright derives Secure from the URL. Chromium sends secure cookies on localhost.
        url: origin.replace(/^http:/, "https:"),
        name: "__Host-tf_" + name,
        httpOnly: name === "session" || name === "resume",
        sameSite: name === "resume" ? "Lax" : "Strict",
        value: name === "owner" ? "studio" : name === "resume" ? "1" : "fixture".repeat(6),
      })),
    );
  }
  await page.route("**/*", (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (desktop) {
      const root = resolve("apps/desktop/dist");
      const path = resolve(root, "." + (url.pathname === "/" ? "/index.html" : url.pathname));
      return path.startsWith(root + sep) ? route.fulfill({ path }) : route.abort();
    }
    if (url.pathname.startsWith("/api/"))
      return route.fulfill({
        ...answer(url.pathname.slice(4) + url.search, request.postData()),
        headers: { "X-Ohmail-Account": "studio" },
      });
    return route.continue();
  });
  return { page, unknown };
}

import { createServer } from "node:http";
import { createReadStream } from "node:fs";
import { once } from "node:events";
import { chromium, expect as browserExpect, type Page } from "@playwright/test";
import { build } from "esbuild";
import { expect, it } from "vitest";

const queued = {
  id: "provider",
  status: "active",
  lastSyncedAt: null,
  updatedAt: new Date(Date.UTC(2027, 0, 11, 12)).toISOString(),
};
const finished = new Date(Date.UTC(2027, 0, 11, 12, 0, 6)).toISOString();

// Focus and visibility are set independently of the headless tab manager.
async function visibility(page: Page, hidden: boolean) {
  await page.evaluate((hidden) => {
    Object.defineProperties(document, {
      visibilityState: { configurable: true, get: () => (hidden ? "hidden" : "visible") },
      hasFocus: { configurable: true, value: () => !hidden },
    });
    document.dispatchEvent(new Event("visibilitychange"));
  }, hidden);
}

async function checkInvitation({
  available,
  partial,
  reads,
}: {
  available: number;
  partial: boolean;
  reads: number;
}) {
  const { outputFiles } = await build({
    entryPoints: ["apps/webapp/test/calendar-check-page/entry.ts"],
    bundle: true,
    write: false,
    format: "esm",
    loader: { ".css": "empty", ".svg": "dataurl" },
    define: {
      "process.env.NODE_ENV": '"production"',
      "process.env.NEXT_PUBLIC_BUILD": '"test"',
      "process.env.NEXT_PUBLIC_APP_VERSION": '"0.0.0"',
    },
    conditions: ["ohmail-source"],
    logLevel: "error",
  });
  const held = Promise.withResolvers<void>();
  const posted = Promise.withResolvers<void>();
  let invited = false;
  let pulls = 0;
  // Keep the notification in Chromium until the worker handles its click.
  // A desktop notification service can dismiss it after a successful post.
  const browser = await chromium.launch({
    channel: "chromium",
    args: ["--disable-features=NativeNotifications"],
  });
  const server = createServer((request, response) => {
    if (request.url === "/check" && request.method === "POST") {
      posted.resolve();
      void held.promise.then(() => {
        response.end(JSON.stringify({ connection: queued, seq: 1 }));
      });
    } else if (request.url === "/sync") {
      pulls++;
      const connection =
        invited || (partial && pulls > 1)
          ? { ...queued, lastSyncedAt: finished, updatedAt: finished }
          : queued;
      response.end(JSON.stringify({ connection, invited }));
    } else if (request.url === "/sw.js") {
      response.setHeader("Content-Type", "text/javascript");
      createReadStream("apps/webapp/public/sw.js")
        .on("error", (error) => response.destroy(error))
        .pipe(response);
    } else if (request.url === "/page.js") {
      response.setHeader("Content-Type", "text/javascript");
      response.end(outputFiles[0]!.text);
    } else {
      response.setHeader("Content-Type", "text/html");
      response.end('<button>Check now</button><script type="module" src="/page.js"></script>');
    }
  }).listen(0, "127.0.0.1");
  try {
    if (!server.listening) await once(server, "listening");
    const address = server.address() as { port: number };
    const origin = `http://127.0.0.1:${address.port}`;
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await context.grantPermissions(["notifications"], { origin });
    const [mail, calendar] = await Promise.all([context.newPage(), context.newPage()]);
    await calendar.clock.install();
    await Promise.all([mail.goto(`${origin}/mail`), calendar.goto(`${origin}/calendar`)]);
    for (const page of [mail, calendar]) {
      await browserExpect(page.locator("body")).toHaveAttribute("data-ready", "true");
      await page.waitForFunction(() => navigator.serviceWorker.controller?.state === "activated");
      expect(await page.evaluate(() => Notification.permission)).toBe("granted");
    }
    const check = await calendar.getByRole("button", { name: "Check now" }).boundingBox();
    expect(check).not.toBeNull();
    await calendar.clock.pauseAt(await calendar.evaluate(() => Date.now() + 500));
    await calendar.mouse.click(check!.x + check!.width / 2, check!.y + check!.height / 2);
    await posted.promise;
    await Promise.all([visibility(mail, true), visibility(calendar, true)]);
    held.resolve();
    await browserExpect(calendar.locator("body")).toHaveAttribute("data-accepted", "true");
    const completed = (count: number) =>
      browserExpect(calendar.locator("body")).toHaveAttribute("data-reads", String(count));
    await completed(1);
    // Wait for each fetch to settle before advancing the timer for the next one.
    for (let elapsed = 8_000; elapsed <= available; elapsed += 8_000) {
      await calendar.clock.runFor(8_000);
      await completed(elapsed / 8_000 + 1);
    }
    await calendar.clock.runFor(available % 8_000);
    if (partial) await browserExpect(calendar.locator("body")).toHaveAttribute("data-last-synced", finished);
    invited = true;
    await calendar.clock.runFor(8_500);

    await expect.poll(() => pulls, { timeout: 3500 }).toBe(reads);
    await browserExpect(calendar.locator("body")).toHaveAttribute("data-invited", "true");
    await browserExpect(calendar.locator("body")).toHaveAttribute("data-posts", "1");
    // Counting a post precedes the service worker's asynchronous display receipt.
    await browserExpect(calendar.locator("body")).toHaveAttribute("data-shown", "true");
    const notifications = () =>
      calendar.evaluate(async () => {
        const reg = await navigator.serviceWorker.ready;
        return (await reg.getNotifications()).map(({ title, tag }) => ({ title, tag }));
      });
    await expect.poll(notifications).toEqual([{ title: "Garden visit", tag: "ohmail-cal-invitation" }]);

    const worker = context.serviceWorkers()[0]!;
    await worker.evaluate(async () => {
      const sw = globalThis as unknown as {
        registration: ServiceWorkerRegistration;
        dispatchEvent(event: Event): void;
        NotificationEvent: new (type: string, init: { notification: Notification }) => Event;
      };
      const [notification] = await sw.registration.getNotifications();
      sw.dispatchEvent(new sw.NotificationEvent("notificationclick", { notification: notification! }));
    });
    await browserExpect(calendar).toHaveURL(/#\/cal\/week\/2027-01-12\/e\/garden-visit$/);
    await Promise.all([visibility(mail, false), visibility(calendar, false)]);
    await expect.poll(() => pulls, { timeout: 3500 }).toBe(reads + 2);
    await expect.poll(notifications).toEqual([]);
    // Mail first sees the event on refocus, when its emitter declines platform delivery.
    await browserExpect(mail.locator("body")).toHaveAttribute("data-posts", "1");
    await browserExpect(calendar.locator("body")).toHaveAttribute("data-posts", "1");
    await browserExpect(mail.locator("body")).toHaveAttribute("data-shown", "false");
    expect(await notifications()).toEqual([]);
  } finally {
    held.resolve();
    await browser.close();
    server.close();
    server.closeAllConnections();
  }
}

it.each([
  { timing: "the first provider read", available: 0, partial: false, reads: 2 },
  {
    timing: "an earlier page that already updated the connection",
    available: 17_000,
    partial: true,
    reads: 4,
  },
  { timing: "a provider read that takes 35 seconds", available: 35_000, partial: false, reads: 6 },
])("opens one hidden browser invitation after $timing", checkInvitation, 25_000);

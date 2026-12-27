import { address, longSender, piles, world } from "./world.mjs";

async function route(page, path) {
  await page.evaluate((to) => {
    location.hash = "#/" + to;
  }, path);
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
}
const shown = (page, selector) => page.locator(selector).first().waitFor({ state: "visible" });

async function mail(page, visit, empty) {
  for (const [id, path] of Object.entries(piles)) {
    await visit(id + (empty ? "-empty" : "-list"), async () => {
      // Unmount the previous pile so a retained empty list cannot satisfy
      // the next visit during a lazy load.
      if (empty) {
        await route(page, "settings");
        await shown(page, "[data-settings-menu] .oh-row");
      }
      await route(page, path);
      if (!empty && page.viewportSize().width === 390 && (id === "news" || id === "receipts")) {
        await page
          .getByText("Workshop " + id, { exact: false })
          .first()
          .waitFor();
        return;
      }
      await shown(
        page,
        empty
          ? (id === "ohbox" ? ".ob-list" : ".pl-list") + " .oh-empty:not([role=status]) .oh-empty-label"
          : `.oh-row[data-id="${id}"],.oh-row[data-message-id="${id}"]`,
      );
    });
    const viewport = page.viewportSize();
    if (!empty && id === "news" && viewport.width === 390) {
      await visit("news-unfolded", async () => {
        await page.setViewportSize({ width: 900, height: 960 });
        await shown(page, '[data-stream-window="news"] [data-stream-item]');
      });
      await page.setViewportSize(viewport);
    }
    if (!empty)
      await visit(id + "-reader", async () => {
        await route(page, path + "/m/" + id);
        await shown(page, "[data-reading-scroll]");
        await page
          .locator("[data-reading-scroll]")
          .getByText("See you in the workshop for " + id + ".", { exact: false })
          .first()
          .waitFor();
      });
    if (!empty && id === "ohbox" && viewport.width === 390) {
      const row = page.locator("[data-read-column] .oh-messagehead-to").first();
      const details = row.locator("button[data-details]").first();
      for (const unfolded of [false, true]) {
        const name = unfolded ? "reader-unfolded" : "reader";
        await visit(name + "-recipients", async () => {
          if (unfolded) await page.setViewportSize({ width: 900, height: 960 });
          await row.getByText("Lena", { exact: true }).waitFor();
        });
        await visit(name + "-recipient-details", async () => {
          await details.click();
          await shown(page, ".oh-messagehead-lines");
        });
        await details.click();
      }
      await page.setViewportSize(viewport);
    }
  }
}

async function settings(page, visit, calendar, visited) {
  const path = calendar ? "cal/calendars" : "settings";
  const prefix = calendar ? "calendar-settings" : "settings";
  const menu = '[data-settings-menu="' + (calendar ? "calendar" : "") + '"]';
  let ids = [];
  await visit(prefix, async () => {
    await route(page, path);
    const rows = page.locator(menu + " .oh-row[data-id]");
    await rows.first().waitFor();
    ids = await rows.evaluateAll((nodes) => nodes.map((n) => n.dataset.id));
    if (!ids.includes("general")) throw Error("Incomplete settings menu");
  });
  for (const id of ids) {
    if (visited.has(id)) continue;
    visited.add(id);
    await visit(prefix + "-" + id, async () => {
      await route(page, path);
      const row = page.locator(menu + ' .oh-row[data-id="' + id + '"]');
      await row.click();
      await shown(page, ".oh-settingshead-title");
      await page.waitForFunction((wanted) => location.hash.split("?")[0].endsWith("/" + wanted), id);
    });
    if (!calendar && id === "general") {
      const control = page.getByRole("switch", { name: /Send fault reports|Fehlerberichte senden/ });
      await visit("fault-reports-off", async () => {
        await control.scrollIntoViewIfNeeded();
        // Centering the switch can put the preceding rows behind the sticky heading.
        // Scroll back to the first full row after the message previews.
        await control.evaluate((toggle) => {
          const pane = toggle.closest("[data-reading-scroll]");
          const head = pane.querySelector(".oh-settingshead");
          const previews = toggle.closest(".oh-sheet").previousElementSibling.querySelector(".oh-settingtiles");
          const offset = previews.getBoundingClientRect().bottom - head.getBoundingClientRect().bottom;
          if (offset < 0) pane.scrollBy(0, offset);
        });
        await page.locator('.oh-switch[aria-checked="false"]').and(control).waitFor();
      });
      await visit("fault-reports-on", async () => {
        await control.click();
        await page.locator('.oh-switch[aria-checked="true"]').and(control).waitFor();
      });
      await control.click();
      await page.locator('.oh-switch[aria-checked="false"]').and(control).waitFor();
    }
    const viewport = page.viewportSize();
    if (id === "needs-action" && viewport.width === 1280) {
      for (const width of [1100, 800, 720]) {
        await visit("settings-resize-" + width, async () => {
          await page.setViewportSize({ ...viewport, width });
          await shown(page, ".oh-settingshead-title");
        });
      }
      await page.setViewportSize(viewport);
    }
  }
}

async function compose(page, visit) {
  await visit("compose", async () => {
    await route(page, "compose");
    await shown(page, ".oh-composer-foot");
    await shown(page, '.write-verbs button[data-id="send"]');
    await shown(page, ".oh-recipients-ask button");
  });
  await visit("recipients", async () => {
    const input = page.locator('.oh-recipients-line[data-line="people"] input').first();
    await input.click();
    await page.keyboard.insertText(address("workshop-coordination"));
    await page.keyboard.press("Enter");
    await shown(page, ".oh-recipients-person");
    await page.locator(".oh-recipients-subject").fill("Workshop plans");
    await page.locator('.oh-composer [contenteditable="true"]').first().fill("Here are the plans.");
  });
  await visit("attachments", async () => {
    const picture = await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = 1600;
      canvas.height = 900;
      const paint = canvas.getContext("2d");
      paint.fillStyle = "cadetblue";
      paint.fillRect(0, 0, canvas.width, canvas.height);
      return canvas.toDataURL().split(",")[1];
    });
    await page
      .locator('.oh-composer input[type="file"]')
      .first()
      .setInputFiles([
        { name: "drawing.png", mimeType: "image/png", buffer: Buffer.from(picture, "base64") },
        { name: "plan.txt", mimeType: "text/plain", buffer: Buffer.from("Workshop") },
      ]);
    await shown(page, ".oh-attachroom button");
  });
}

async function calendar(page, visit) {
  for (const [path, view] of Object.entries({
    week: ".cw-week",
    month: ".cal-mo",
    year: ".cal-yr",
    agenda: ".cal-ag",
    find: ".cal-sr",
    "from-mail": ".oh-listhead",
    day: ".cd-day",
  }))
    await visit("calendar-" + path, async () => {
      await route(page, "cal/" + path);
      await shown(page, view);
    });
  for (const id of ["single", "repeating"]) {
    await visit("event-" + id, async () => {
      await route(page, "cal/day");
      await page.locator(`.cd-day [data-record="${id}"]`).first().click();
      await shown(page, ".oh-ecard");
    });
    await visit("edit-" + id, async () => {
      await page
        .getByRole("button", { name: /^(Edit|Bearbeiten)$/ })
        .first()
        .click();
      await shown(page, ".oh-ecard[data-editing]");
    });
    const viewport = page.viewportSize();
    if (id === "repeating" && viewport.width === 390) {
      await visit("edit-repeating-short", async () => {
        await page.setViewportSize({ ...viewport, height: 680 });
        await shown(page, ".oh-ecard[data-editing]");
      });
      await page.setViewportSize(viewport);
    }
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
  }
}

async function screener(page, visit, surface) {
  for (const [id, suffix] of [
    ["waiting", ""],
    ["decided", "/screened"],
    ["spam", "/spam"],
    ["review", ""],
  ]) {
    await visit("screener-" + id, async () => {
      await route(page, "screener" + suffix);
      const row = page
        .locator(".oh-row")
        .filter({ hasText: "Alexandra " + id })
        .first();
      await row.waitFor();
      if (id === "review") {
        await page.getByRole("button", { name: /^(AI: not sure|KI: unsicher)/ }).click();
        await shown(page, '[role="menu"]');
      }
    });
    const viewport = page.viewportSize();
    if (id === "waiting" && surface === "web" && viewport.width === 390) {
      // Keep the touch pointer while rotating the tablet beside the reader.
      for (const [width, height] of [[768, 1024], [1024, 768], [1180, 820], [1366, 1024]]) {
        await visit("screener-tablet-" + width, async () => {
          await page.setViewportSize({ width, height });
          await page.waitForFunction(() => {
            const rows = document.querySelectorAll(".pl-scroll .oh-row");
            const tools = document.querySelector(".sc-tools");
            if (!tools || rows.length < 2) return false;
            return [...rows].every((row) => {
              const chip = row.querySelector(".sc-mailbox-badge > *");
              return row.getBoundingClientRect().top >= tools.getBoundingClientRect().bottom
                && row.querySelector(".oh-row-address")?.clientWidth > 0
                && row.querySelector(".oh-row-preview")?.clientWidth > 0
                && chip && chip.scrollWidth <= chip.clientWidth;
            });
          });
        });
      }
      await page.setViewportSize(viewport);
    }
  }
  await page.keyboard.press("Escape");
}

async function reports(page, visit) {
  for (const [id, name] of [
    ["park", /^(Park|Parken)/],
    ["later", /^(Later|Später)/],
    ["delete", /^(Delete|Löschen)/],
  ]) {
    await visit("toast-" + id, async () => {
      await route(page, "ohbox/m/ohbox");
      await shown(page, "[data-reading-scroll]");
      await page
        .locator(id === "delete" ? ".oh-actionpanel [data-more]" : '.oh-actionpanel [data-id="later"]')
        .first()
        .click();
      await page.locator(".oh-menu-item").filter({ hasText: name }).first().click();
      if (id === "delete") {
        await visit("confirm-delete", () => shown(page, ".oh-dialog-acts"));
        await page
          .locator(".oh-dialog-acts button")
          .filter({ hasText: /^(Move|Verschieben)/ })
          .first()
          .click();
      }
      await shown(page, ".oh-report button");
    });
    if (id !== "delete")
      await visit("undo-" + id, async () => {
        const undo = page.locator(".oh-report button").first();
        await undo.click();
        await undo.waitFor({ state: "hidden" });
        await shown(page, '.oh-row[data-id="ohbox"]');
      });
  }
}

export async function tour(page, visit, { state, surface, origin }) {
  if (state === "calendar-read") {
    let finish;
    const held = new Promise((resolve) => {
      finish = resolve;
    });
    let retry = false;
    await page.route("**/api/sync/snapshot**", async (request) => {
      if (retry) return request.fallback();
      const url = new URL(request.request().url());
      if (url.searchParams.get("phase") === "calendar") {
        await held;
        return request.fulfill({ status: 503, json: { error: { code: "unavailable" } } });
      }
      const data = world("en", false)("/sync/snapshot");
      const changes = data.changes.filter((row) => row.type !== "calendar_event");
      return request.fulfill({
        json: { ...data, changes, calendarWindow: undefined },
        headers: { "X-Ohmail-Account": "studio" },
      });
    });
    await visit("calendar-read-loading", async () => {
      await page.goto(origin + "/#/cal/agenda");
      await shown(page, ".cal-ag .oh-rowsshape");
    });
    await visit("calendar-read-failed", async () => {
      finish();
      await page
        .getByRole("button", { name: /Try again|Erneut versuchen/ })
        .first()
        .waitFor();
    });
    await visit("calendar-read-retry", async () => {
      retry = true;
      await page
        .getByRole("button", { name: /Try again|Erneut versuchen/ })
        .first()
        .click();
      await shown(page, ".cal-ag-list [data-record]");
    });
    return;
  }
  if (state === "calendar-preview") {
    await visit("calendar-preview-agenda", async () => {
      await page.goto(origin + "/#/cal/agenda");
      await shown(page, '.cal-ag-list [data-save="warn"]');
      await shown(page, '.cal-ag-list [data-save="server"]');
    });
    await visit("calendar-preview-reader", async () => {
      await page.locator('.cal-ag-list [data-record="single"]').first().click();
      await shown(page, ".oh-ecard-status");
    });
    await visit("calendar-preview-activity", async () => {
      await page.keyboard.press("Escape");
      await page.locator(".oh-ecard").waitFor({ state: "hidden" });
      await page.goBack();
      await shown(page, '.cal-ag-list [data-record="single"]');
      if (await page.locator(".oh-ecard").count()) throw new Error("Back reopened the event");
      await page
        .locator(
          ".oh-railfoot-tools.oh-sync-rail button[aria-haspopup=dialog]:visible, .oh-sync-phone button[aria-haspopup=dialog]:visible",
        )
        .first()
        .click();
      await shown(page, ".oh-waitrow");
    });
    await visit("calendar-preview-search", async () => {
      await page.keyboard.press("Escape");
      await route(page, "cal/find?q=Workshop");
      await shown(page, '.cal-sr [data-save="warn"]');
    });
    await visit("calendar-preview-month", async () => {
      await route(page, "cal/month");
      await shown(page, ".cal-mo");
    });
    await visit("calendar-preview-offline", async () => {
      await route(page, "cal/day");
      await shown(page, ".cd-day");
      await page.context().setOffline(true);
      await page
        .getByText(/offline/i)
        .first()
        .waitFor({ state: "visible" });
    });
    await page.context().setOffline(false);
    return;
  }
  if (state === "signin") {
    await visit("onboarding", async () => {
      await page.goto(origin + (surface === "desktop" ? "/" : "/join"));
      await shown(page, ".way-stage button, form input,.door-tile");
    });
    await visit("signin", async () => {
      if (surface === "desktop") await page.locator(".door-tile").last().click();
      else await page.goto(origin + "/login");
      await shown(page, ".way-stage input,.join-input,.join-actions button,form .oh-page button");
    });
    return;
  }
  await visit(state + "-start", async () => {
    await page.goto(origin + "/#/ohbox");
    await shown(page, ".oh-listhead-title");
    await shown(
      page,
      state === "empty" ? ".ob-list .oh-empty:not([role=status]) .oh-empty-label" : ".oh-row",
    );
  });
  if (state === "reports") return reports(page, visit);
  await visit(state + "-navigation", async () => {
    const drawer = page.locator("[data-drawer-toggle]:visible");
    if (await drawer.count()) await drawer.first().click();
    await shown(page, '[data-rail-id="action"] .oh-railentry');
    const ids = await page
      .locator("[data-rail-id]")
      .evaluateAll((rows) => rows.map((row) => row.dataset.railId));
    const known = new Set([
      ...Object.keys(piles),
      "screener",
      "drafts",
      "settings",
      "search",
      "history",
      "trash",
      "tags",
      "folder",
      "write",
    ]);
    if (ids.some((id) => !known.has(id))) throw Error("Add the new navigation destination to the tour");
  });
  await page.keyboard.press("Escape");
  await mail(page, visit, state === "empty");
  if (state === "empty") {
    if (surface === "web") {
      const answer = page.getByRole("button", { name: /^(Not now|Nicht jetzt)$/ });
      await visit("fault-reports-question", async () => {
        await route(page, "first-run?mailbox=workshop");
        await answer.scrollIntoViewIfNeeded();
        await page.getByRole("button", { name: /^(Send reports|Berichte senden)$/ }).waitFor();
      });
      await visit("fault-reports-declined", async () => {
        await answer.click();
        await answer.waitFor({state:"hidden"});
      });
    }
    return;
  }
  await screener(page, visit, surface);
  for (const [id, path, selector] of [
    ["search", "search?q=Workshop", ".sr-list .oh-row"],
    ["history", "history", ".history-head"],
    ["trash", "trash", ".oh-listhead"],
    ["drafts", "drafts", '.oh-row[data-id="planned"]'],
    ["scheduled-letter", "drafts/m/planned", ".oh-actionpanel-verb"],
    ["tags", "tag", ".oh-listhead"],
    ["tag", "tag/exhibition", ".pl-list .oh-row"],
    ["folder", "folder/studio", ".pl-list .oh-listhead"],
    ["address", "address/" + encodeURIComponent(address("ohbox")), ".sr-below"],
  ])
    await visit(id, async () => {
      await route(page, path);
      await shown(page, selector);
    });
  await visit("long-sender", async () => {
    await route(page, "address/" + encodeURIComponent(address("action")));
    await page.getByRole("heading", { name: longSender, exact: true }).waitFor();
  });
  const visited = new Set();
  await settings(page, visit, false, visited);
  await calendar(page, visit);
  await settings(page, visit, true, visited);
  if (surface === "web")
    await visit("mailbox-name", async () => {
      await route(page, "first-run/add");
      await page.getByText(/^(Other|Andere) \(IMAP\)$/).click();
      await page.getByRole("textbox", { name: /^(Your name|Dein Name)$/ }).waitFor();
      await page.locator('.mbx-connect-form button[type="submit"]').scrollIntoViewIfNeeded();
      await page.locator(".oh-page-body").evaluate((body) => body.scrollTo(0, body.scrollHeight));
    });
  await compose(page, visit);
}

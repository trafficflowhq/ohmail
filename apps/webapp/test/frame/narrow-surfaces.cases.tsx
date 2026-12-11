import { resolve } from "node:path";
import type { ReactNode } from "react";
import type { Browser, Page } from "@playwright/test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { AgendaRow, CalendarHead, TimeGrid, ViewSwitch } from "@ohmail/ui/calendar";
import { Row, RuleLine, SettingsSheet, TagLine } from "@ohmail/ui/mail";
import { Button } from "@ohmail/ui/base";
import { afterEach, describe, expect, it, onTestFinished } from "vitest";
import { entryPageOf, pageOf } from "../../../../packages/app/test/support/browser-page.js";
import { fakeWindow } from "../../../../packages/app/test/support/fake-window.js";
import { layoutPlan } from "../../../../packages/app/src/frame/layout-plan.js";
import { RulesPane, rulesStates } from "../../../../packages/app/src/settings/rules/index.js";
import { WeekView } from "../../../../packages/app/src/week/index.js";
import { date, mountView } from "../../../../packages/app/test/support/time-views.js";
import { TextProvider } from "@ohmail/app/text";
import en from "../../messages/en.json";
import { message, mountMailFrame } from "../_registered-mail-frame.js";

function draw(node: ReactNode): string {
  return render(node).container.innerHTML;
}

function paper(html: string, device = "desktop", css = "") {
  return pageOf({ html, root: `data-device="${device}" data-scheme="light" data-touch="0"` }, css);
}

async function capture(page: Page, name: string) {
  const folder = process.env.OHMAIL_LAYOUT_CAPTURES;
  if (folder) await page.screenshot({ path: resolve(folder, `${name}.png`) });
}

export function narrowSurfaceCases(browser: () => Browser) {
  describe("narrow surfaces", () => {
    afterEach(cleanup);

    async function tab(width: number, height: number) {
      const page = await browser().newPage({ viewport: { width, height }, reducedMotion: "reduce" });
      onTestFinished(() => page.close());
      return page;
    }

    it.each([
      [840, 900],
      [1024, 768],
    ])("keeps a letter readable at %i by %i", async (width, height) => {
      const view = fakeWindow("desktop");
      view.resize(width, height);
      const subject = "The kiln is fixed and Friday is pizza night";
      const { address, el } = await mountMailFrame("#/ohbox", [message("kiln", { subject })], {
        window: view,
      });
      const row = await screen.findByRole("option", { name: new RegExp(subject) });
      fireEvent.click(row);
      expect(address.read()).toContain("kiln");
      const root = [...document.documentElement.attributes]
        .filter(({ name }) => name !== "data-face" && name !== "data-theme")
        .map(({ name, value }) => `${name}="${value}"`)
        .join(" ");
      const page = await tab(width, height);
      await page.setContent(entryPageOf({ inner: el.innerHTML, root }));
      await capture(page, `mail-${width}`);
      const reader = (await page.locator(".fr-reading").boundingBox())!;
      expect(reader.width, subject).toBeGreaterThanOrEqual(320);
      expect(reader.x + reader.width).toBeLessThanOrEqual(width);
      expect(await page.locator(".fr-frame").getAttribute("data-rail")).toBe("icons");
    });

    it.each([
      [840, 900],
      [1024, 768],
    ])("keeps calendar navigation visible at %i by %i", async (width, height) => {
      const page = await tab(width, height);
      const view = fakeWindow("desktop");
      view.resize(width, height);
      const plan = layoutPlan(view.read());
      const action = (label: string) => ({ label, onPress: () => undefined });
      const head = draw(
        <CalendarHead
          title="November 16–22"
          shortTitle="Nov 16–22"
          hot
          titleSamples={[{ full: "November 16–22", short: "Nov 16–22" }]}
          goTo={action("Go to date")}
          week={{ word: "Week", short: "W", number: 47, label: "Week 47" }}
          before={action("Previous week")}
          after={action("Next week")}
          today={action("Today")}
          views={
            <ViewSwitch
              label="Views"
              value="week"
              views={["Day", "Week", "Month", "Year"].map((label) => ({ label, value: label.toLowerCase() }))}
              onChange={() => undefined}
            />
          }
          search={action("Search")}
          agenda={{ ...action("Agenda"), on: true }}
          more={action("More")}
        />,
      );
      await page.setContent(
        paper(
          `<div class="oh-root fr-root"><div class="fr-frame" data-rail="${plan.rail}"><div class="fr-columns"><div></div><main>${head}</main></div></div></div>`,
          plan.device,
        ),
      );
      await capture(page, `calendar-navigation-${width}`);
      for (const name of ["Previous week", "Next week", "Today", "Search"]) {
        const button = page.getByRole("button", { name, exact: true });
        expect(await button.isVisible(), name).toBe(true);
        expect(await button.evaluate((el) => el.getBoundingClientRect().right), name).toBeLessThanOrEqual(
          width,
        );
      }
    });

    it.each([
      [600, 800],
      [840, 900],
      [1024, 768],
      [1440, 900],
    ])("keeps the time axis legible at %i by %i", async (width, height) => {
      const page = await tab(width, height);
      const day = { id: "today", weekday: "Wed", date: "18", label: "Wednesday 18", today: true };
      const html = draw(
        <TimeGrid
          days={[day]}
          heads={false}
          firstHour={13}
          hourHeight={40}
          hourLabels={["13:00", "14:00", "15:00", "16:00"]}
          now={{ minutes: 14 * 60 + 42, label: "14:42" }}
        />,
      );
      await page.setContent(paper(`<div class="oh-root">${html}</div>`));
      await capture(page, `calendar-time-${width}`);
      const now = (await page.getByText("14:42", { exact: true }).boundingBox())!;
      const collision = await page.locator(".oh-tg-hr:not([data-now])").evaluateAll(
        (labels, time) =>
          labels.some((label) => {
            const tick = label.getBoundingClientRect();
            return tick.bottom > time.y && time.y + time.height > tick.top;
          }),
        now,
      );
      expect(collision).toBe(false);
    });

    it("names each day of the week at 600 by 800", async () => {
      const page = await tab(600, 800);
      const view = fakeWindow("desktop");
      view.resize(600, 800);
      const plan = layoutPlan(view.read());
      const { container } = mountView(WeekView, { anchor: date(2026, 11, 18), plan });
      await page.setContent(paper(`<div class="oh-root">${container.innerHTML}</div>`, plan.device));
      await capture(page, "calendar-week-600");
      const headers = page.locator(".oh-tg-day:visible");
      expect(await headers.count()).toBe(7);
      expect(await headers.allTextContents()).toEqual(
        expect.arrayContaining([expect.stringContaining("Wed")]),
      );
    });

    it("wraps a long title in the wide Agenda panel", async () => {
      const page = await tab(1440, 900);
      const title = "Design critique for foldable and desktop calendar layouts";
      const row = draw(<AgendaRow mark={{ kind: "calendar", tone: 210 }} title={title} time="15:00" />);
      await page.setContent(
        paper(
          `<div class="oh-root cal-body-panel" data-agenda-panel>${row}</div>`,
          "desktop",
          ".cal-body-panel { inline-size: var(--cal-side-width); }",
        ),
      );
      await capture(page, "calendar-agenda-1440");
      const titleBox = page.getByText(title, { exact: true });
      expect(
        await titleBox.evaluate((el) => {
          const range = document.createRange();
          range.selectNodeContents(el);
          return new Set(Array.from(range.getClientRects(), (rect) => rect.top)).size;
        }),
      ).toBeGreaterThan(1);
    });

    it("shows just one sheet for empty Rules at 1440 pixels", async () => {
      const page = await tab(1440, 900);
      const model = rulesStates({
        rules: [],
        intro: null,
        introHeld: "",
        facets: [],
        waiting: [],
        refusal: { lead: "", why: null },
        locked: "",
      }).empty.model;
      const html = draw(
        <TextProvider locale="en" messages={en} timeZone="UTC">
          <RulesPane model={model} />
        </TextProvider>,
      );
      await page.setContent(
        paper(`<div class="oh-root" style="max-width: 740px; margin: auto">${html}</div>`),
      );
      await capture(page, "settings-empty-rules");
      expect(await page.locator(".oh-sheet:visible").count()).toBe(1);
    });

    it("keeps Rules and Tags actions in their rows", async () => {
      const page = await tab(1440, 900);
      const html = draw(
        <>
          <SettingsSheet>
            <RuleLine
              who="The workshop"
              goes="goes to Ohbox"
              origin="From a filing rule"
              act={
                <Button kind="quiet" size="s">
                  Revoke
                </Button>
              }
            />
          </SettingsSheet>
          <SettingsSheet>
            <TagLine
              hue={210}
              name="Pottery Project"
              value="Four messages"
              colour={{ label: "Colour" }}
              acts={
                <>
                  <Button kind="quiet" size="s">
                    Rename
                  </Button>
                  <Button kind="quiet" size="s">
                    Delete
                  </Button>
                </>
              }
            />
          </SettingsSheet>
        </>,
      );
      await page.setContent(
        paper(`<div class="oh-root" style="max-width: 740px; margin: auto">${html}</div>`),
      );
      await capture(page, "settings-rows");
      for (const row of [".oh-ruleline", ".oh-settingline"]) {
        expect.soft(await page.locator(row).evaluate((el) => el.scrollWidth - el.clientWidth), row).toBe(0);
      }
    });

    it.each([600, 1920])("leaves room before the hovered Done pill at %i pixels", async (width) => {
      const page = await tab(width, 800);
      const html = draw(
        <Row
          who="The workshop"
          people={[]}
          subject="Your talk is in!"
          open
          preview={"Wabi-sabi for web people and what we can learn from pottery. ".repeat(3)}
          when="15:00"
          quick={{ label: "Done", icon: "check", onPress: () => undefined }}
        />,
      );
      await page.setContent(paper(`<div class="oh-root" style="width: min(100%, 420px)">${html}</div>`));
      await page.locator(".oh-row").hover();
      await page
        .locator(".oh-row-quick")
        .evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
      await capture(page, `done-${width}`);
      const gap = await page.getByRole("button", { name: "Done" }).evaluate((button) => {
        const fade = button.parentElement!.querySelector(".oh-row-quick-fade")!;
        const solidAt = getComputedStyle(fade).backgroundImage.match(/\s(\d+(?:\.\d+)?)px\)$/);
        const room = button.getBoundingClientRect().left - fade.getBoundingClientRect().left;
        return { room, solidAt: Number(solidAt?.[1]) };
      });
      expect(gap.room).toBeGreaterThanOrEqual(24);
      expect(gap.solidAt).toBeGreaterThanOrEqual(gap.room);
    });
  });
}

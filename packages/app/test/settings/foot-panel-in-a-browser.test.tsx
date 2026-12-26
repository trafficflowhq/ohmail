/** @vitest-environment jsdom */
/** THE ONE ACTION AT A SETTINGS PAGE'S FOOT ON A PHONE: in the middle, the same rim at both ends, its shadow uncut. */
import { cleanup, render } from "@testing-library/react";
import { afterAll, beforeAll, expect, it } from "vitest";
import { ActionPanel, AddPanel, SettingLine, SettingsHead, SettingsSheet, Sheet } from "@ohmail/ui/mail";
import { chromium, pageOf } from "../support/browser-page.js";

let browser: Awaited<ReturnType<typeof chromium.launch>> | null = null;
beforeAll(async () => {
  browser = await chromium.launch();
}, 120_000);
afterAll(async () => {
  await browser?.close();
});

it("stands in the middle of the window, evenly in its capsule, and no box around it cuts its shadow", async () => {
  render(
    <div className="oh-root">
      <Sheet
        kind="reading"
        foot={
          <ActionPanel
            label="Invites"
            items={[
              { id: "make", label: "Make an invite link", icon: "plus", kind: "ink", onPress: () => {} },
            ]}
          />
        }
      >
        <SettingsHead title="Invites" />
      </Sheet>
    </div>,
  );
  const html = document.body.innerHTML;
  cleanup();
  const page = await browser!.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await page.setContent(
      pageOf({ html, root: 'data-face="paper" data-scheme="light" data-device="phone" data-touch="1"' }),
    );
    const drawn = await page.evaluate(() => {
      const bar = document.querySelector(".oh-actionpanel-bar")!.getBoundingClientRect();
      const verb = document.querySelector(".oh-actionpanel-verb")!.getBoundingClientRect();
      const cuts = [];
      for (
        let el = document.querySelector(".oh-actionpanel");
        el && !el.matches(".oh-sheet");
        el = el.parentElement
      )
        if (getComputedStyle(el).overflowX !== "visible") cuts.push(el.className);
      return {
        off: Math.abs(Math.round((bar.left + bar.right) / 2 - innerWidth / 2)),
        rims: [Math.round(verb.left - bar.left), Math.round(bar.right - verb.right)],
        cuts,
      };
    });
    expect(drawn.off).toBe(0);
    expect(drawn.rims[0]).toBe(drawn.rims[1]);
    expect(drawn.cuts).toEqual([]);
  } finally {
    await page.close();
  }
});

it.each([
  { width: 1280, height: 700, device: "desktop" },
  { width: 390, height: 700, device: "phone" },
])("lets the last of a long list be read over the field that adds to it at $width px", async (room) => {
  const rows = Array.from({ length: 40 }, (_, i) => `Tag ${i + 1}`);
  render(
    <div className="oh-root">
      <Sheet
        kind="reading"
        foot={
          <AddPanel
            label="New tag"
            placeholder="Name a new tag…"
            value="Paperwork"
            onChange={() => {}}
            refusal="You already have a tag called “Paperwork”."
            add={{ label: "Add", disabled: true, onPress: () => {} }}
          />
        }
      >
        <SettingsHead title="Tags" />
        <SettingsSheet>
          {rows.map((row) => (
            <SettingLine key={row} label={row}>
              <button type="button">{`Rename ${row}`}</button>
            </SettingLine>
          ))}
        </SettingsSheet>
      </Sheet>
    </div>,
  );
  const html = document.body.innerHTML;
  cleanup();
  const phone = room.device === "phone";
  const page = await browser!.newPage({
    viewport: { width: room.width, height: room.height },
    hasTouch: phone,
  });
  try {
    await page.setContent(
      pageOf(
        {
          html,
          root: `data-face="paper" data-scheme="light" data-device="${room.device}" data-touch="${phone ? 1 : 0}"`,
        },
        ".oh-root,.oh-sheet{height:100%}.oh-sheet{display:flex;flex-direction:column}",
      ),
    );
    const drawn = await page.evaluate(() => {
      const scroll = document.querySelector<HTMLElement>(".oh-sheet-scroll")!;
      scroll.scrollTop = scroll.scrollHeight;
      const last = [...scroll.querySelectorAll("button")].at(-1)!.getBoundingClientRect();
      const panel = document.querySelector(".oh-addpanel")!.getBoundingClientRect();
      const stops = [...document.querySelectorAll("button,input")].map(
        (el) => el.closest(".oh-addpanel") !== null,
      );
      return {
        clear: last.bottom <= panel.top,
        inside: panel.left >= 0 && panel.right <= innerWidth && panel.bottom <= innerHeight,
        after: stops.indexOf(true) === stops.lastIndexOf(false) + 1,
      };
    });
    expect(drawn).toEqual({ clear: true, inside: true, after: true });
  } finally {
    await page.close();
  }
});

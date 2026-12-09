/**
 * THE OPEN INVITES' DATE LINE ON A PHONE: the row holds the name, the line "Made … · expires …" and the verb that
 * takes the invite back. At phone width the line ran into the verb's room and stopped at an ellipsis, hiding the
 * very day the invite runs out. Laid out in Chromium under every sheet the product page loads, in the pane's own
 * markup: on each row the date line is drawn whole, not clipped.
 */
import { createHash } from "node:crypto";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { InvitesPane } from "../../../src/account/invites/InvitesPane.js";
import { invitesStates } from "../../../src/account/invites/states.js";
import { TextProvider, type Messages } from "../../../src/text/index.js";
import accountEn from "../../../messages/account.en.json" with { type: "json" };
import ownEn from "../../../messages/account-invites.en.json" with { type: "json" };
import { FOR_NOBODY, FOR_RAHEL } from "./fake-door.js";
import { chromium, pageOf } from "../../support/browser-page.js";

const PART = createHash("sha256").update("invite-expiry fixture").digest("base64url");
const LINK = `https://mail.lichtgrat.example/join/invite#${PART}`;
const EN: Messages = { ...accountEn, ...ownEn };

type Browser = Awaited<ReturnType<typeof chromium.launch>>;
let browser: Browser | null = null;
beforeAll(async () => {
  browser = await chromium.launch();
}, 120_000);
afterAll(async () => {
  await browser?.close();
});

/** The pane's open-invite rows, as the pane draws them, laid out in the phone's window. */
async function rowsOnPhone() {
  const long: typeof FOR_RAHEL = {
    id: "i-3",
    name: "Rahel Beck-Brennenberg the third",
    made: "10 Aug 2026",
    expires: "17 Aug 2026",
  };
  const model = {
    ...invitesStates({ invite: FOR_RAHEL, link: LINK, failed: "no" }).open.model,
    invites: [FOR_RAHEL, FOR_NOBODY, long],
  };
  const html = renderToStaticMarkup(
    <TextProvider locale="en" messages={EN} timeZone="Europe/Zurich">
      <InvitesPane model={model} factor={() => null} qr={() => null} />
    </TextProvider>,
  );
  const root = `data-face="paper" data-scheme="light" data-device="phone" data-touch="1"`;
  const tab = await browser!.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await tab.setContent(pageOf({ html, root }, "", ["packages/app/src/account/invites/placement.css"]));
    await tab.evaluate(() => document.fonts.ready);
    return await tab.evaluate(() =>
      [...document.querySelectorAll(".oh-settingline-text")].map((line) => ({
        text: line.textContent ?? "",
        /** Overflow of the hidden, nowrap line: what the ellipsis eats. */
        cut: line.scrollWidth - line.clientWidth,
      })),
    );
  } finally {
    await tab.close();
  }
}

describe("the open invites on a phone", () => {
  it("draws each row's date line whole: the day it expires is not cut off beside the verb", async () => {
    const lines = await rowsOnPhone();
    expect(lines.length).toBe(3);
    for (const line of lines) {
      expect(line.text).toContain("expires");
      expect(line.cut, `date line "${line.text}"`).toBeLessThanOrEqual(1);
    }
  });
});

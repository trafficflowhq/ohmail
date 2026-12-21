import { createRequire } from "node:module";
import { resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, expect, it } from "vitest";
import { launch } from "../../../../test/compare/render.mjs";
import { Tag } from "../../src/base/index.js";
import { Row, Rows, type RowProps } from "../../src/mail/index.js";
import { DEVICES, entryCss, pageOf } from "../compare/harness.js";

const requirePlaywright = createRequire(resolve(process.cwd(), "package.json"));
const { chromium } = requirePlaywright("@playwright/test") as typeof import("@playwright/test");
let browser: Awaited<ReturnType<typeof launch>>;
beforeAll(async () => {
  browser = await launch(chromium);
}, 120_000);
afterAll(async () => {
  await browser?.close();
});

const domain = "accounts.receivables.example";
const address = ["settlements", domain].join("@");
const name = "A sender with a name that takes much more space than the row";
const options = { keepAddressDomain: true };

for (const width of [260, 400]) {
  it(`keeps the sender's whole domain visible when the row is ${width}px wide`, async () => {
    const row = renderToStaticMarkup(
      <Row
        {...options}
        who={name}
        address={address}
        people={[{ name, address }]}
        subject="Statement"
        when="08:40"
        labels={["2 held"]}
        listing={{ name: "Statement", selected: false }}
      />,
    );
    const page = await browser.newPage();
    try {
      await page.setContent(`<!doctype html><html data-face="paper" data-device="desktop" data-touch="0">
        <head><style>${await entryCss("mail")}</style></head>
        <body><div style="width:${width}px">${row}</div></body></html>`);
      const visible = await page
        .getByRole("button", { name: "Statement" })
        .locator("..")
        .evaluate((element, domainText) => {
          const walk = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
          for (let text = walk.nextNode(); text; text = walk.nextNode()) {
            const start = text.textContent?.indexOf(domainText) ?? -1;
            if (start < 0) continue;
            const range = document.createRange();
            range.setStart(text, start);
            range.setEnd(text, start + domainText.length);
            return [...range.getClientRects()].every((rect) => {
              if (rect.width === 0 || rect.height === 0) return false;
              const rowRect = element.getBoundingClientRect();
              if (rect.right > rowRect.right + 1) return false;
              for (let node = text.parentElement; node && node !== element; node = node.parentElement) {
                if (getComputedStyle(node).overflowX === "visible") continue;
                const clip = node.getBoundingClientRect();
                if (rect.left < clip.left - 1 || rect.right > clip.right + 1) return false;
              }
              return true;
            });
          }
          return false;
        }, domain);
      expect(visible).toBe(true);
    } finally {
      await page.close();
    }
  }, 30_000);
}

async function drawnRow(row: string, width: number, device: "phone" | "desktop") {
  const page = await browser.newPage();
  await page.setContent(`<!doctype html><html data-face="paper" data-device="${device}" data-touch="${device === "phone" ? 1 : 0}">
    <head><style>${await entryCss("mail")}</style></head>
    <body><div style="width:${width}px">${row}</div></body></html>`);
  return page;
}

/* A sender with no name stands as the address itself: its local part gives all its room before the domain breaks,
   so the domain breaks only when it alone is wider than the line. */
const bare = ["support", "cinderl0ck-secure.example"].join("@");
for (const width of [200, 240, 284, 300, 320, 340]) {
  it(`gives up a bare address's local part before its domain breaks, ${width}px wide`, async () => {
    const row = renderToStaticMarkup(
      <Row
        {...options}
        who={bare}
        people={[{ name: bare, address: bare }]}
        subject="Your account"
        when="12 Jul"
        listing={{ name: "Your account", selected: false }}
      />,
    );
    const page = await drawnRow(row, width, "phone");
    try {
      const read = await page.locator(".oh-row-first").evaluate((line) => {
        const local = line.querySelector<HTMLElement>(".oh-address-local")!;
        const domain = line.querySelector<HTMLElement>(".oh-address-domain")!;
        const one = line.querySelector<HTMLElement>(".oh-row-when")!.getBoundingClientRect().height;
        return {
          broken: domain.getBoundingClientRect().height > one * 1.5,
          local: local.getBoundingClientRect().width,
        };
      });
      if (read.broken) expect(read.local, "the domain broke while the local part kept room").toBeLessThan(1);
    } finally {
      await page.close();
    }
  }, 30_000);
}

/* Outside the Screener the address gives way to the name, which is never cut to a letter or two: it keeps the least
   width every row's name keeps. (In the Screener the name gives way to the address.) */
const lena = ["lena.hartmann", "accounts.receivables.example"].join("@");
for (const width of [360, 520]) {
  it(`keeps a few letters of the sender's name beside the address outside the Screener, ${width}px wide`, async () => {
    const row = renderToStaticMarkup(
      <Row
        who="Lena Hartmann-Oberholzer"
        address={lena}
        people={[{ name: "Lena Hartmann-Oberholzer", address: lena }]}
        subject="Statement"
        when="12 Jul"
        listing={{ name: "Statement", selected: false }}
      />,
    );
    const page = await drawnRow(row, width, "phone");
    try {
      const read = await page.locator(".oh-row-who").evaluate((who) => ({
        width: who.getBoundingClientRect().width,
        em: parseFloat(getComputedStyle(who).fontSize),
      }));
      expect(read.width, "the name is cut to a letter or two").toBeGreaterThanOrEqual(read.em * 3 - 1);
    } finally {
      await page.close();
    }
  }, 30_000);
}

/* In the Screener the name gives way to the whole address, but never down to nothing: it keeps the same few letters
   every row's name keeps, so the person sees whom they decide on and can press it. */
const noah = ["noah.baumann5070", "strangers.example.com"].join("@");
for (const width of [360, 420]) {
  it(`keeps a few letters of the sender's name beside the whole address in the Screener, ${width}px wide`, async () => {
    const row = renderToStaticMarkup(
      <Row
        {...options}
        who="Noah Baumann"
        address={noah}
        people={[{ name: "Noah Baumann", address: noah }]}
        subject="Intro: copper lantern"
        when="20:08"
        listing={{ name: "Intro: copper lantern", selected: false }}
      />,
    );
    const page = await drawnRow(row, width, "desktop");
    try {
      const read = await page.locator(".oh-row-who").evaluate((who) => ({
        width: who.getBoundingClientRect().width,
        em: parseFloat(getComputedStyle(who).fontSize),
      }));
      expect(read.width, "the name is squeezed to nothing").toBeGreaterThanOrEqual(read.em * 3 - 1);
    } finally {
      await page.close();
    }
  }, 30_000);
}

it("keeps the address and preview beside a long sender and suggestion on a touch tablet", async () => {
  const row = renderToStaticMarkup(
    <Row
      {...options}
      who={name}
      address={address}
      people={[{ name, address }]}
      subject="Workshop plans for the autumn exhibition and the opening weekend"
      preview="Could you confirm the opening hours?"
      when="26. Okt."
      tag={<span>Personal</span>}
      place={{ word: "Kein Vorschlag", choose: { label: "Wählen" }, choices: [] }}
      listing={{ name: "Workshop", selected: false }}
    />,
  );
  const page = await browser.newPage();
  try {
    await page.setContent(`<!doctype html><html data-face="paper" data-device="fold" data-touch="1">
      <head><style>${await entryCss("mail")}</style></head>
      <body class="oh-root"><div style="width:300px">${row}</div></body></html>`);
    await page.evaluate(() => document.fonts.ready);
    const layout = await page.locator(".oh-row-slot").evaluate((slot) => {
      const box = (selector: string) => slot.querySelector(selector)!.getBoundingClientRect();
      const row = box(".oh-row");
      const who = box(".oh-row-who");
      const address = box(".oh-row-address-words");
      const subject = box(".oh-row-subject");
      const preview = box(".oh-row-preview");
      const choice = box(".oh-row-beside button");
      return {
        sender: who.width > 0 && address.width > 0 && who.right <= address.left && address.top < who.bottom,
        subject: subject.width > 0 && subject.top >= who.bottom && subject.right <= choice.left,
        preview: preview.width > 0 && preview.top >= subject.bottom && preview.right <= choice.left,
        control:
          choice.height >= 44 &&
          choice.top >= address.bottom &&
          choice.right <= row.right &&
          choice.bottom <= row.bottom,
      };
    });
    expect(layout).toEqual({ sender: true, subject: true, preview: true, control: true });
  } finally {
    await page.close();
  }
}, 30_000);

const row: RowProps = {
  who: "Sam",
  people: [{ name: "Sam", address: "" }],
  unread: true,
  when: "Today",
  subject: "Workshop plans",
  preview: "Can we meet next week?",
  onOpen() {},
};
const mailbox = (
  <span>
    <Tag truncateOnPhone>Work</Tag>
  </span>
);
const choose = { label: "Choose a place", onPress() {} };

function suggestion(word: string, icon: "news" | "out"): RowProps["place"] {
  return {
    word,
    choose,
    accept: { label: word, onPress() {} },
    choices: [
      { word, label: word, shortcut: icon === "news" ? "r" : "n", icon, suggested: true, onPress() {} },
    ],
  };
}

it.each(["phone", "fold"] as const)(
  "keeps the mail row spacing beside touch decisions on %s",
  async (device) => {
    const [width, height] = DEVICES[device].window;
    const page = await browser.newPage({ viewport: { width, height }, hasTouch: true });
    try {
      await page.setContent(
        await pageOf(
          "mail",
          {
            key: "Row/Waiting",
            place: "block",
            width: device === "phone" ? width : 360,
            render: () => (
              <Rows label="Mail">
                <Row {...row} mailbox="Work" />
                <Row {...row} tag={mailbox} place={suggestion("News", "news")} />
                <Row {...row} tag={mailbox} place={suggestion("Aussortieren", "out")} />
                <Row {...row} tag={mailbox} place={{ word: "AI: not sure", choose }} />
              </Rows>
            ),
          },
          { device, face: "paper", scheme: "light" },
        ),
      );
      await page.evaluate(() => document.fonts.ready);
      const destinations = page.locator(".oh-row-beside .oh-row-place-word[data-kind=fill]");
      expect(await destinations.allInnerTexts()).toEqual(["News", "Aussortieren"]);
      const [mail, ...waiting] = await page.locator(".oh-row").evaluateAll((rows) =>
        rows.map((el) => {
          const box = el.getBoundingClientRect();
          const rect = (selector: string) => el.querySelector(selector)!.getBoundingClientRect();
          const subject = rect(".oh-row-subject");
          const preview = rect(".oh-row-preview");
          const lines = [rect(".oh-row-who"), subject, preview, rect(".oh-avatar"), rect(".oh-dot")];
          const label = document.createRange();
          label.selectNodeContents(el.querySelector(".oh-tag")!);
          lines.push(label.getBoundingClientRect());
          const controls = [...el.parentElement!.querySelectorAll(".oh-row-beside button")].map((button) => {
            const target = button.getBoundingClientRect();
            const single = !button.parentElement!.hasAttribute("data-two");
            const phone = document.documentElement.dataset.device === "phone";
            const bottom = phone && single ? subject.bottom : preview.bottom;
            const word = button.querySelector(":scope > span:not(.oh-vh)")?.getBoundingClientRect();
            const whole = word && word.width > 0 && word.left >= target.left && word.right <= target.right;
            return (
              target.left >= Math.max(subject.right, preview.right) &&
              target.right <= box.right &&
              target.top >= box.top &&
              target.bottom <= box.bottom &&
              target.height >= 44 &&
              target.width >= 44 &&
              (single || (button.hasAttribute("aria-haspopup") ? target.width === 44 : whole)) &&
              Math.abs(target.top + target.bottom - subject.top - bottom) < 2
            );
          });
          return { layout: [box.height, ...lines.map((line) => line.top - box.top)], controls };
        }),
      );
      for (const sender of waiting) expect(sender.layout).toEqual(mail!.layout);
      expect(waiting[0]!.controls).toEqual([true, true]);
      expect(waiting[1]!.controls).toEqual([true, true]);
      expect(waiting[2]!.controls).toEqual([true]);
    } finally {
      await page.close();
    }
  },
);

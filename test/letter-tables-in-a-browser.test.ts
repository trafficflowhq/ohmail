import { chromium, type Browser, type Page } from "@playwright/test";
import { build } from "esbuild";
import { afterAll, beforeAll, expect, it } from "vitest";

const schedule = [
  ["Workshop", "Location", "Weekday", "Opening", "Closing", "Instructor", "Capacity", "Reserved", "Remaining"],
  ["Weaving", "Orchard", "Monday", "09:30", "11:30", "Marigold", "18", "12", "6"],
  ["Printing", "Garden", "Wednesday", "12:30", "14:30", "Juniper", "24", "16", "8"],
  ["Ceramics", "Riverside", "Saturday", "14:00", "17:30", "Rosemary", "16", "11", "5"],
].map((cells, i) => {
  const tag = i ? "td" : "th";
  return `<tr>${cells.map(word => `<${tag}>${word}</${tag}>`).join("")}</tr>`;
}).join("");

const letters = {
  schedule: {
    width: 0,
    html: `<style>table{border-collapse:collapse}th,td{padding:8px;border-bottom:1px solid #bbb}
      th,footer{background:#16443b;color:white}footer{padding:14px}</style>
      <header style="background:#f6d898;padding:16px">Community workshops</header>
      <p>Welcome back! These sessions still have places available.</p>
      <table width="100%">${schedule}</table><footer>Bookings close on Sunday.</footer>`,
  },
  newsletter: {
    width: 600,
    html: `<table cellpadding="24" cellspacing="0" style="width:600px;background:#fff2da">
      <tr><td style="background:#713e21;color:white">The winter kitchen</td></tr>
      <tr><td><h2>Roasting roots</h2>Pick the smallest carrots and roast them whole with thyme.</td></tr>
      <tr><td>Next week we make a lemon tart.</td></tr></table>`,
  },
  nested: {
    width: 480,
    html: `<table width="100%"><tr><td><table width="480" cellpadding="16" bgcolor="#e8f5ed">
      <tr><td colspan="2">The garden diary</td></tr><tr><td>Planting season</td>
      <td>Start the seedlings under glass.</td></tr></table></td></tr></table>`,
  },
  responsive: {
    width: 0,
    html: `<style>.card{width:100%;max-width:620px;table-layout:fixed}
      @media screen and (max-width:500px){.card td{display:block}}</style>
      <table class="card" cellpadding="18" bgcolor="#edf2fb"><tr>
      <td><strong>Morning</strong><p>Meet near the fountain for a walking tour.</p></td>
      <td><strong>Afternoon</strong><p>Visit the new gallery overlooking the lake.</p></td></tr></table>`,
  },
  programme: {
    width: 1080,
    html: `<table width="1080" cellpadding="14" bgcolor="#eae2f4">
      <tr><td>Main stage</td><td>Listening room</td></tr>
      <tr><td>Chamber orchestra</td><td>Open rehearsal</td></tr></table>`,
  },
  outlook: {
    width: 720,
    html: `<!--[if mso]><v:rect style="width:540pt"><v:fill color="navy"/></v:rect><![endif]-->
      <table class="MsoNormalTable" cellpadding="12" style="width:540pt;mso-table-lspace:0pt">
      <tr><td bgcolor="#153b61" style="color:white">Library bulletin</td></tr>
      <tr><td><p class="MsoNormal">The reading room reopens on Thursday.</p></td></tr></table>`,
  },
  attributes: {
    width: 760,
    html: `<table width="760" cellpadding="20" cellspacing="0"><tr>
      <td width="380" bgcolor="#ffeac3">Season ticket</td><td width="380" bgcolor="#e4eaf2">Balcony seating</td>
      </tr></table>`,
  },
  prose: {
    width: 0,
    html: "<p>Hello again,</p><p>Could you bring your sketchbook to the workshop on Saturday?</p><p>Many thanks!</p>",
  },
  rtl: {
    width: 680,
    html: `<table width="680" dir="rtl" cellpadding="16" bgcolor="#f6efd9">
      <tr><th>البرنامج</th><th>الوقت</th></tr><tr><td>جولة في الحديقة</td><td>صباح السبت</td></tr></table>`,
  },
};

let browser: Browser;
let page: Page;
beforeAll(async () => {
  const bundle = await build({
    entryPoints: ["apps/webapp/test/reader-frame/table-page.tsx"],
    bundle: true, write: false, outdir: "out", format: "esm", conditions: ["ohmail-source"], jsx: "automatic",
    loader: { ".woff2": "dataurl", ".svg": "text" },
    define: { "process.env.NODE_ENV": '"production"' },
  });
  browser = await chromium.launch();
  page = await browser.newPage({ hasTouch: true, isMobile: true });
  await page.route("**/*", route => route.fulfill({
    contentType: "text/html",
    body: `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
      <body style="margin:0"><main class="oh-root" id="root" style="display:flex;height:100vh;flex-direction:column"></main>`,
  }));
  await page.goto("http://letter.invalid/");
  await page.addStyleTag({ content: bundle.outputFiles.find(f => f.path.endsWith(".css"))!.text });
  await page.addScriptTag({ type: "module", content: bundle.outputFiles.find(f => f.path.endsWith(".js"))!.text });
});
afterAll(async () => browser?.close());

async function read(html: string, scheme: string, width: number) {
  await page.setViewportSize({ width, height: 720 });
  const previous = await page.locator("[data-read-column]").elementHandles();
  await page.evaluate(([html, theme]) => {
    document.documentElement.setAttribute("data-webkit-gtk", "");
    (window as Window & { readLetter(html: string, scheme: string): void }).readLetter(html!, theme!);
  }, [html, scheme]);
  if (previous[0]) await previous[0].waitForElementState("hidden");
  await page.waitForFunction(() => {
    const frame = document.querySelector("iframe");
    return frame ? !!frame.style.height && !!frame.contentDocument?.body?.querySelector("table")
      : !!document.querySelector(".msg-table,.msg-p,.msg-line");
  }, undefined, { timeout: 4000 });
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
}

function geometry() {
  const frame = document.querySelector("iframe");
  const doc = frame?.contentDocument ?? document;
  const body = frame ? doc.body : document.querySelector(".mb")!;
  const table = body.querySelector("table table") ?? body.querySelector("table");
  const scale = Number(doc.documentElement.style.getPropertyValue("--ohmail-scale") || 1);
  const column = frame?.clientWidth ?? body.clientWidth;
  const split: string[] = [];
  const collisions: string[] = [];
  const walker = doc.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const cell = node.parentElement?.closest("td,th");
    if (!cell) continue;
    const bounds = cell.getBoundingClientRect();
    for (const word of node.textContent!.matchAll(/\S+/gu)) {
      const range = doc.createRange();
      range.setStart(node, word.index!);
      range.setEnd(node, word.index! + word[0].length);
      const rects = Array.from(range.getClientRects());
      if (new Set(rects.map(r => Math.round(r.top))).size > 1) split.push(word[0]);
      if (rects.some(r => r.left < bounds.left - 1 || r.right > bounds.right + 1)) collisions.push(word[0]);
    }
  }
  const box = table?.getBoundingClientRect();
  return {
    framed: !!frame, column, scale, split, collisions, inset: parseFloat(getComputedStyle(body).paddingLeft), width: table?.offsetWidth ?? 0,
    left: box?.left ?? 0, right: box?.right ?? 0,
    height: frame?.clientHeight ?? body.clientHeight,
    painted: body.getBoundingClientRect().height,
    outer: body.querySelector("table")?.offsetWidth ?? 0,
    end: body.lastElementChild!.getBoundingClientRect().bottom - body.getBoundingClientRect().top,
    layout: table && getComputedStyle(table).tableLayout,
    direction: table && getComputedStyle(table).direction,
    stacked: table && getComputedStyle(table.querySelector("td")!).display === "block",
    filter: getComputedStyle(body).filter,
    text: body.textContent,
  };
}

it("zooms into the fitted table and pans across the letter by touch", async () => {
  await read(letters.schedule.html, "light", 390);
  const session = await page.context().newCDPSession(page);
  const frame = await page.locator("iframe").boundingBox();
  const y = Math.round(frame!.y + frame!.height / 2);
  const pinch = async (out: boolean) => {
    for (let step = 0; step <= 22; step++) {
      const distance = out ? 22 + step * 4 : 112 - step * 5;
      await session.send("Input.dispatchTouchEvent", {
        type: step === 0 ? "touchStart" : "touchMove",
        touchPoints: [{ x: 150 - distance, y, id: 1 }, { x: 150 + distance, y, id: 2 }],
      });
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
    }
    await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  };
  try {
    await pinch(true);
    await page.waitForFunction(() => window.visualViewport!.scale > 1.3, undefined, { timeout: 3000 });
    const before = await page.evaluate(() => window.visualViewport!.offsetLeft);
    for (let x = 160; x >= 40; x -= 12) {
      await session.send("Input.dispatchTouchEvent", {
        type: x === 160 ? "touchStart" : "touchMove", touchPoints: [{ x, y }],
      });
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
    }
    await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await page.waitForFunction(start => window.visualViewport!.offsetLeft > start, before, { timeout: 2000 });
    expect(await page.evaluate(() => window.visualViewport!.offsetLeft)).toBeGreaterThan(before);
    await pinch(false);
    await page.waitForFunction(() => window.visualViewport!.scale === 1, undefined, { timeout: 3000 });
  } finally {
    await session.send("Emulation.setPageScaleFactor", { pageScaleFactor: 1 });
    await session.detach();
  }
});

it("fits the complete letter at each reading width and keeps responsive and prose mail fluid", async () => {
  for (const width of [390, 1024, 1280]) {
    for (const scheme of ["light", "dark"]) {
      for (const [name, sample] of Object.entries(letters)) {
        await read(sample.html, scheme, width);
        const id = `${name}-${width}-${scheme}`;
        const shots = process.env.LETTER_SHOTS;
        if (shots) await page.screenshot({ path: `${shots}/${id}.png` });
        const g = await page.evaluate(geometry);
        expect.soft(g.framed, id).toBe(name !== "prose");
        expect.soft(g.split, id).toEqual([]);
        expect.soft(g.collisions, id).toEqual([]);
        expect.soft(g.left, id).toBeGreaterThanOrEqual(-1);
        expect.soft(g.end, id).toBeLessThanOrEqual(g.height + 1);
        expect.soft(Math.abs(g.height - g.painted), id).toBeLessThanOrEqual(1);
        if (name === "responsive") {
          expect.soft(g.layout, id).toBe("fixed");
          expect.soft(g.stacked, id).toBe(width === 390);
          expect.soft(g.width, id).toBeLessThanOrEqual(620);
        }
        if (name === "rtl") expect.soft(g.direction, id).toBe("rtl");
        if (name === "prose") expect.soft(g.text, id).toContain("sketchbook");
        if (name !== "prose") expect.soft(g.filter, id).toBe("none");
        if (width === 390 && g.framed) {
          // On a phone the design gives up its width, never its type size; only the timetable has to pan.
          const seen = await page.evaluate(narrowReading);
          expect.soft(seen, id).toMatchObject({ outside: [], pans: name === "schedule" ? 1 : 0, sideways: false, cut: false });
          expect.soft(g.scale, id).toBe(1);
          if (sample.width) expect.soft(g.right, id).toBeGreaterThan(g.column * 0.9);
          continue;
        }
        expect.soft(g.width, id).toBeGreaterThanOrEqual(sample.width);
        expect.soft(g.right, id).toBeLessThanOrEqual(g.column + 1);
        if (sample.width) {
          expect.soft(g.scale, id).toBeCloseTo(Math.min(1, g.column / (g.outer + 2 * g.inset)), 3);
        }
        if (sample.width > g.column - 2 * g.inset) {
          expect.soft(g.scale, id).toBeLessThan(1);
          expect.soft(g.right, id).toBeGreaterThan(g.column * 0.9);
        } else if (name !== "schedule") {
          expect.soft(g.scale, id).toBe(1);
        }
        if (name === "schedule") {
          expect.soft(g.width, id).toBeGreaterThan(690);
        }
      }
    }
  }
}, 90000);

/** What a person sees of the letter: its sentences' painted size, what leaves the column, and what pans by itself. */
function narrowReading() {
  const frame = document.querySelector("iframe")!;
  const doc = frame.contentDocument!;
  const column = frame.clientWidth;
  const scale = Number(doc.documentElement.style.getPropertyValue("--ohmail-scale") || 1);
  const pans = [...doc.body.querySelectorAll<HTMLElement>("*")].filter((el) =>
    getComputedStyle(el).overflowX === "auto" && el.scrollWidth > el.clientWidth);
  const inPan = (el: Element) => pans.some((pan) => pan.contains(el));
  const sizes: number[] = [];
  const outside: string[] = [];
  const texts = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  for (let node = texts.nextNode(); node; node = texts.nextNode()) {
    const said = node.nodeValue!.trim();
    if (!said) continue;
    const el = node.parentElement!;
    if (said.length >= 20) sizes.push(parseFloat(getComputedStyle(el).fontSize) * scale);
    const range = doc.createRange();
    range.selectNodeContents(node);
    if (!inPan(el) && range.getBoundingClientRect().right > column + 1) outside.push(said.slice(0, 20));
  }
  for (const img of doc.images) if (!inPan(img) && img.getBoundingClientRect().right > column + 1) outside.push(img.alt);
  const last = doc.body.lastElementChild!.getBoundingClientRect();
  return {
    smallest: Math.min(...sizes),
    outside,
    pans: pans.length,
    sideways: doc.documentElement.scrollWidth * scale > column + 1 && doc.documentElement.getAttribute("data-ohmail-fitclip") !== "",
    cut: last.bottom > frame.clientHeight + 1,
    empty: frame.clientHeight - last.bottom,
  };
}

const forced = {
  layout: `<table width="1000" cellpadding="20" cellspacing="0" bgcolor="#fff2da"><tr><td width="1000">
    <h2 style="font-size:28px">The winter kitchen</h2>
    <p style="font-size:16px">Pick the smallest carrots and roast them whole with thyme and a little honey.</p></td></tr>
    <tr><td><table width="960" cellspacing="0"><tr><td><img src="cid:roots" width="1600" height="400" alt="Roots"
      style="min-width:1200px;width:1600px"></td></tr></table></td></tr>
    <tr><td style="font-size:14px">Next week we make a lemon tart with the last of the winter fruit.</td></tr></table>`,
  columns: `<table width="640" cellspacing="0"><tr>
    <td width="320"><table width="320"><tr><td style="font-size:15px">Linen shirts in four quiet colours for the garden.</td></tr></table></td>
    <td width="320"><table width="320"><tr><td style="font-size:15px">Light jackets with deep pockets for the evening.</td></tr></table></td>
    </tr></table>`,
  boxes: `<div style="width:900px;min-width:900px;background:#eef"><div style="min-width:700px;padding:20px">
    <p style="font-size:16px">The library opens earlier in winter and closes after the last reader has gone home.</p><table cellpadding="8" bgcolor="#dde"><tr><td>Plan a visit</td></tr></table></div></div>`,
};

it.each([390, 360, 320])("reads a letter laid out for a desk at its own type size on a phone of %i px", async (width) => {
  for (const [name, html] of Object.entries(forced)) {
    await read(html, "light", width);
    if (process.env.LETTER_SHOTS) await page.screenshot({ path: `${process.env.LETTER_SHOTS}/forced-${name}-${width}.png` });
    const seen = await page.evaluate(narrowReading);
    expect.soft(seen, `${name} ${width}`).toMatchObject({ outside: [], pans: 0, sideways: false, cut: false });
    expect.soft(seen.smallest, `${name} ${width}`).toBeGreaterThanOrEqual(12);
    expect.soft(seen.empty, `${name} ${width}`).toBeLessThanOrEqual(60);
  }
  await read(forced.layout, "light", width);
  const picture = await page.frameLocator("iframe").getByRole("img", { name: "Roots" }).boundingBox();
  expect(picture!.width / picture!.height).toBeCloseTo(4, 1);
});

it("pans a grid that cannot be narrower by itself, and keeps the sentences around it in the column", async () => {
  const cells = (tag: string, word: (i: number) => string) =>
    Array.from({ length: 12 }, (_, i) => `<${tag}>${word(i)}</${tag}>`).join("");
  const grid = `<table border="1" aria-label="Harvest"><tr>${cells("th", (i) => `Orchard${i}`)}</tr>
    <tr>${cells("td", (i) => `${i}00.50`)}</tr></table>`;
  for (const html of [
    `<p style="font-size:16px">Here are the figures of the last harvest, by orchard and in kilograms.</p>${grid}
      <p style="font-size:16px">Please check your own orchard before the end of the week.</p>`,
    `<table width="800"><tr><td style="font-size:16px">Here are the figures of the last harvest, by orchard.</td></tr>
      <tr><td>${grid}</td></tr></table>`,
  ]) {
    await read(html, "light", 390);
    const seen = await page.evaluate(narrowReading);
    expect(seen).toMatchObject({ outside: [], pans: 1, sideways: false, cut: false });
    expect(seen.smallest).toBeGreaterThanOrEqual(12);
    const frame = page.frameLocator("iframe");
    const pan = frame.getByRole("table", { name: "Harvest" });
    const last = frame.getByRole("cell", { name: "1100.50" });
    const reached = async () => {
      const [box, cell] = [await pan.boundingBox(), await last.boundingBox()];
      return cell!.x + cell!.width <= box!.x + box!.width + 1;
    };
    expect(await reached()).toBe(false);
    const held = () => pan.evaluate((el) => el.ownerDocument.activeElement === el);
    for (let i = 0; i < 20 && !(await held()); i++) await page.keyboard.press("Tab");
    expect(await held(), "no key reaches the grid").toBe(true);
    for (let i = 0; i < 30 && !(await reached()); i++) await page.keyboard.press("ArrowRight");
    await expect.poll(reached).toBe(true);
    await pan.evaluate((el) => { el.scrollLeft = 0; });
    const at = (await pan.boundingBox())!;
    await page.mouse.move(at.x + 40, at.y + at.height / 2);
    await page.mouse.wheel(4000, 0);
    await expect.poll(reached).toBe(true);
  }
});

it("scrolls a wide table whatever its sender wrote on it, and gives the writing back as it was", async () => {
  const cells = Array.from({ length: 12 }, (_, i) => `<td>Orchard${i}</td>`).join("");
  for (const written of [
    "overflow:hidden!important",
    "overflow-x:clip !important;width:1400px !important;min-width:1400px!important;height:9px!important",
    "display:table!important; margin: 16px 0;",
    "overflow:hidden!important;/* open",
    "overflow:hidden!important;font-family:'open",
  ]) {
    await read(`<style>table[style="${written.slice(0, 12)}"], table[style^="${written.slice(0, 12)}"] { color: rgb(1, 2, 3) }</style>
      <p style="font-size:16px">Here are the figures of the last harvest, by orchard.</p>
      <table style="${written}"><tr>${cells}</tr></table>`, "light", 360);
    const seen = () => page.evaluate(() => {
      const table = document.querySelector("iframe")!.contentDocument!.querySelector("table")!;
      table.scrollLeft = 9999;
      const last = table.querySelector("td:last-child")!.getBoundingClientRect();
      return {
        moved: table.scrollLeft > 0, reached: last.right <= table.getBoundingClientRect().right + 1,
        whole: table.clientHeight >= last.height, colour: getComputedStyle(table).color, style: table.getAttribute("style"),
      };
    });
    expect.soft(await seen(), written).toMatchObject({ moved: true, reached: true, whole: true });
    // The sender's words stay letter for letter, unless they end inside a comment or a string.
    if (!written.includes("open")) expect.soft((await seen()).colour, written).toBe("rgb(1, 2, 3)");
    expect.soft(await page.evaluate(narrowReading), written).toMatchObject({ outside: [], pans: 1, sideways: false });
    await page.setViewportSize({ width: 1024, height: 720 });
    await expect.poll(async () => (await seen()).style, written).toBe(written);
  }
});

it("puts nothing of its own between the sender's elements, so their rules reach what they reached before", async () => {
  const cells = Array.from({ length: 12 }, (_, i) => `<td>Orchard${i}</td>`).join("");
  const html = `<style>
      div { opacity: 0; display: none; position: absolute; transform: translateX(900px) }
      body > table:nth-child(3) td { color: rgb(1, 2, 3) }
      p + table { border-top: 3px solid rgb(4, 5, 6) }
      table:last-of-type { margin-top: 7px }
      table[tabindex], [data-ohmail-pan], [data-ohmail-released], [data-ohmail-pans] table, [data-ohmail-narrow] table { opacity: 0 }
    </style>
    <p style="font-size:16px">Here are the figures of the last harvest, by orchard.</p><table height="40"><tr>${cells}</tr>
    <tr><td height="90">Kilograms</td></tr></table><p>Please check your own.</p>`;
  const seen = () => page.evaluate(() => {
    const doc = document.querySelector("iframe")!.contentDocument!;
    const table = doc.querySelector("table")!;
    const css = getComputedStyle(table);
    return {
      tree: [...doc.body.querySelectorAll("*")].map((el) => `${el.parentElement!.tagName}>${el.tagName}`),
      marks: [...doc.body.querySelectorAll("*")].map((el) => el.getAttributeNames().filter((name) => name !== "style").join()),
      pans: css.overflowX === "auto" && table.scrollWidth > table.clientWidth,
      drawn: table.checkVisibility({ opacityProperty: true, visibilityProperty: true }),
      cell: getComputedStyle(table.querySelector("td")!).color,
      edge: css.borderTopColor, gap: css.marginTop,
      whole: table.scrollHeight <= table.clientHeight + 1 && table.clientHeight >= 90,
    };
  });
  await read(html, "light", 1024);
  const wide = await seen();
  expect(wide).toMatchObject({
    pans: false, drawn: true, cell: "rgb(1, 2, 3)", edge: "rgb(4, 5, 6)", gap: "7px", whole: true,
  });
  await read(html, "light", 360);
  expect(await seen()).toEqual({ ...wide, pans: true });
  expect(await page.evaluate(narrowReading)).toMatchObject({ outside: [], pans: 1, sideways: false, cut: false });
});

it("lays the same letter out for a wide column again when the window turns", async () => {
  await read(forced.columns, "light", 390);
  const at = () => page.evaluate(geometry);
  expect(await at()).toMatchObject({ scale: 1 });
  expect((await at()).outer).toBeLessThan(390);
  await page.setViewportSize({ width: 1024, height: 720 });
  await expect.poll(async () => (await at()).outer).toBeGreaterThanOrEqual(640);
  expect((await at()).scale).toBe(1);
  await page.setViewportSize({ width: 390, height: 720 });
  await expect.poll(async () => (await at()).scale).toBe(1);
  expect((await at()).right).toBeLessThanOrEqual((await at()).column + 1);
});

const link = `https://track.example.invalid/c/${"a7f3e9".repeat(50)}`;

it("keeps the size of a letter that holds one very long word, and scrolls only what is wider than any design", async () => {
  for (const width of [390, 1024]) {
    const sizes: Record<string, { scale: number; right: number; column: number; sideways: boolean; pans: number }> = {};
    const plain = letters.newsletter.html;
    for (const [name, html] of Object.entries({
      plain,
      beside: `${plain}<p>${link}</p>`,
      inCell: plain.replace("lemon tart.", `lemon tart. <a href="https://example.invalid">${link}</a>`),
      sheet: `<p>Hello Anna,</p><table border="1" style="width:1400px"><tr>${"<td>Column with text</td>".repeat(14)}</tr></table><p>${link}</p>`,
    })) {
      await read(html, "light", width);
      if (process.env.LETTER_SHOTS) await page.screenshot({ path: `${process.env.LETTER_SHOTS}/long-${name}-${width}.png` });
      sizes[name] = await page.evaluate(() => {
        const doc = document.querySelector("iframe")!.contentDocument!;
        const last = doc.body.lastElementChild!.getBoundingClientRect();
        return {
          scale: Number(doc.documentElement.style.getPropertyValue("--ohmail-scale") || 1),
          right: last.right, column: doc.documentElement.clientWidth,
          sideways: doc.documentElement.getAttribute("data-ohmail-fitclip") === "sideways",
          pans: [...doc.body.querySelectorAll("*")].filter((el) =>
            getComputedStyle(el).overflowX === "auto" && el.scrollWidth > el.clientWidth).length,
        };
      });
    }
    expect.soft(sizes.beside!.scale, `beside ${width}`).toBeCloseTo(sizes.plain!.scale, 2);
    expect.soft(sizes.inCell!.scale, `inCell ${width}`).toBeCloseTo(sizes.plain!.scale, 2);
    expect.soft(sizes.sheet, `sheet ${width}`).toMatchObject(
      width === 390 ? { scale: 1, sideways: false, pans: 1 } : { scale: 1, sideways: true, pans: 0 },
    );
    expect.soft(sizes.sheet!.right, `the sentences beside the sheet ${width}`).toBeLessThanOrEqual(sizes.sheet!.column);
  }
}, 60000);

it("leaves a reading gap above the phone actions at the end of a long letter", async () => {
  await read(letters.newsletter.html.repeat(10), "light", 390);
  const gap = await page.evaluate(() => {
    const pane = document.querySelector("[data-reading-scroll]")!;
    pane.scrollTop = pane.scrollHeight;
    const panel = document.querySelector(".oh-sheet-foot")!;
    return {
      scrolled: pane.scrollTop,
      space: panel.getBoundingClientRect().top - document.querySelector(".oh-message")!.getBoundingClientRect().bottom,
      minimum: parseFloat(getComputedStyle(panel).getPropertyValue("--s4")),
    };
  });
  expect(gap.scrolled).toBeGreaterThan(0);
  expect(gap.space).toBeGreaterThanOrEqual(gap.minimum);
});

const pair = "<tr><td>Auditorium</td><td>Rehearsal</td></tr>";
const grids = {
  fixed: `<table style="width:600px;table-layout:fixed" cellpadding="4">${schedule}</table>`,
  fluid: `<table style="width:100%;max-width:650px;table-layout:fixed" cellpadding="4">${schedule}</table>`,
  compounds: `<table style="width:100%;max-width:600px;table-layout:fixed" cellpadding="8">
    <tr><td>Veranstaltungsprogramm</td><td>Einlasskontrolle</td><td>Vorverkauf</td></tr>
    <tr><td>Kammermusikfestival</td><td>Abends</td><td>Am Eingang</td></tr></table>`,
  sheet: `<style>table{width:1080px;background:#cee}td{padding:16px}</style><table>${pair}</table>`,
  card: `<style>.main{width:480px;background:#cee}</style><table class="main" cellpadding="16">${pair}</table>`,
};

it.each(Object.entries(grids))("keeps the authored grid on a computer and every word inside its cell in %s mail", async (name, html) => {
  for (const width of [390, 1024, 1280]) {
    for (const scheme of ["light", "dark"]) {
      await read(html, scheme, width);
      const id = `${name}-${width}-${scheme}`;
      if (process.env.LETTER_SHOTS) await page.screenshot({ path: `${process.env.LETTER_SHOTS}/${id}.png` });
      const g = await page.evaluate(geometry);
      expect.soft(g.framed, id).toBe(true);
      expect.soft(g.split, id).toEqual([]);
      expect.soft(g.collisions, id).toEqual([]);
      expect.soft(g.left, id).toBeGreaterThanOrEqual(-1);
      expect.soft(g.end, id).toBeLessThanOrEqual(g.height + 1);
      expect.soft(Math.abs(g.height - g.painted), id).toBeLessThanOrEqual(1);
      if (width === 390) {
        const seen = await page.evaluate(narrowReading);
        const timetable = name === "fixed" || name === "fluid";
        expect.soft(seen, id).toMatchObject({ outside: [], pans: timetable ? 1 : 0, sideways: false, cut: false });
        // Three long words that miss the column by a little are drawn a little smaller, still readable.
        if (name === "compounds") expect.soft(g.scale, id).toBeGreaterThanOrEqual(0.8);
        else expect.soft(g.scale, id).toBe(1);
        continue;
      }
      expect.soft(g.right, id).toBeLessThanOrEqual(g.column + 1);
      if (name === "sheet" || name === "card") {
        expect.soft(g.width, id).toBe(name === "sheet" ? 1080 : 480);
        expect.soft(g.filter, id).toBe("none");
      }
      if (name === "fixed") expect.soft(g.width, id).toBeGreaterThanOrEqual(600);
    }
  }
});

const layouts = {
  microsoft: `<table dir="ltr">
    <tr><td style="font-family:Arial;font-size:16px;color:#666;padding-bottom:6px">Microsoft account</td></tr>
    <tr><td style="font-family:Arial;font-size:36px;color:#146abb;padding-bottom:24px">Verify your email address</td></tr>
    <tr><td style="font-family:Arial;font-size:15px;color:#242424;padding-bottom:16px">Use the sample below to confirm your account.</td></tr>
    <tr><td style="font-family:Arial;font-size:18px;color:#242424;padding-bottom:16px">Verification code: <b>EXAMPLE</b></td></tr>
    <tr><td style="font-family:Arial;font-size:15px;color:#242424;padding-bottom:16px"><a href="https://example.invalid/help">Get help signing in</a></td></tr>
    <tr><td style="font-family:Arial;font-size:15px;color:#242424;padding-bottom:8px">Thanks,<br>The account team</td></tr>
    </table><footer><a href="https://example.invalid/privacy">Privacy</a><br>Example postal line</footer>`,
  google: `<table cellspacing="0"><tr><td align="center" style="font-size:24px">Security alert</td></tr>
    <tr><td style="padding:16px">A new browser signed in to your Google account.</td></tr>
    <tr><td align="center"><a href="https://example.invalid/review">Review activity</a></td></tr></table>`,
  apple: `<table role="presentation"><tr><td style="padding:16px">
    <h2>Apple Account updated</h2><p>Your trusted devices have changed.</p></td></tr></table>`,
  github: `<table><tr><td><strong>Garden project</strong></td></tr>
    <tr><td>A new pull request is ready for review.</td></tr>
    <tr><td><a href="https://example.invalid/change">View on GitHub</a></td></tr></table>`,
  receipt: `<table role="presentation" width="100%" cellpadding="12">
    <tr><td colspan="2" style="font-size:24px">Receipt from Paper Shop</td></tr>
    <tr><td>Sketchbook</td><td align="right">CHF 16</td></tr>
    <tr><td>Total paid</td><td align="right"><strong>CHF 16</strong></td></tr></table>`,
  bank: `<table border="0"><tr><td style="font-weight:bold">Deposit received</td></tr>
    <tr><td style="padding-top:12px">Your balance is up to date.</td></tr></table>`,
  newsletter: `<table role="presentation"><tr><td><table role="presentation">
    <tr><td style="font-size:26px">Field notes</td></tr>
    <tr><td>This week we explore the coast.</td></tr></table></td></tr></table>`,
  attributes: `<table align="center" width="100%" bgcolor="#eef5fa" cellpadding="14">
    <tr><td>Winter market</td><td align="right">Free entry</td></tr></table>`,
};

const dataGrids = {
  invoice: `<table border="1"><tr><td>Materials</td><td>24.00</td></tr><tr><td>Tax</td><td>1.50</td></tr></table>`,
  headers: `<table><tr><th>Destination</th></tr><tr><td>Lucerne</td></tr></table>`,
  timetable: `<table><tr><td>Monday</td><td>09:30</td><td>Studio</td></tr>
    <tr><td>Friday</td><td>14:30</td><td>Hall</td></tr></table>`,
  pairs: `<table><tr><td>Colour</td><td>Green</td></tr><tr><td>Size</td><td>Small</td></tr></table>`,
};

it.each(Object.entries(layouts))(
  "keeps the sender's layout without a reader grid in %s mail",
  async (name, html) => {
    for (const width of [1440, 390]) {
      for (const scheme of ["light", "dark"]) {
        await read(html, scheme, width);
        const id = `${name}-${width}-${scheme}`;
        const g = await page.evaluate(geometry);
        expect(g.framed, id).toBe(true);
        expect(g.right, id).toBeLessThanOrEqual(g.column + 1);
        const frame = page.frameLocator("iframe");
        const cells = frame.locator("td");
        const borders = await cells.evaluateAll((items) =>
          items.map((cell) => getComputedStyle(cell).borderTopWidth),
        );
        expect(new Set(borders), id).toEqual(new Set(["0px"]));
        if (name === "microsoft") {
          const heading = await cells.nth(1).evaluate((cell) => {
            const style = getComputedStyle(cell);
            return [style.fontSize, style.color, style.paddingBottom];
          });
          expect(heading, id).toEqual(["36px", "rgb(20, 106, 187)", "24px"]);
          expect(await frame.locator("b").evaluate((el) => getComputedStyle(el).fontWeight), id).toBe("700");
          expect(await frame.locator("footer").innerText(), id).toContain("Privacy");
        }
      }
    }
  },
);

it.each(Object.entries(dataGrids))("keeps the reader grid for %s data", async (name, html) => {
  for (const width of [1440, 390]) {
    await read(html, "light", width);
    const grid = page.locator(".msg-table");
    expect(await grid.count(), name).toBe(1);
    expect(
      await grid
        .locator("td")
        .first()
        .evaluate((cell) => getComputedStyle(cell).borderTopWidth),
    ).toBe("1px");
    expect((await page.evaluate(geometry)).split, name).toEqual([]);
  }
});

const draft = `<p class="MsoNormal">Hello, could you send the revised draft on Thursday?</p>
  <p class="MsoNormal">The team would like to read it before our meeting. Many thanks!</p>`;
const logo = '<td><img src="cid:logo" width="56" height="56" alt="Logo"></td>';
const signature = `<table class="MsoNormalTable" border="0"><tr>${logo}
  <td><p style="color:navy">Sam Example</p><p>Project lead</p></td></tr></table>`;
const correspondence = {
  "Outlook signature": draft + signature,
  "Outlook reply":
    draft +
    signature +
    `<p><b>From:</b> Jo<br><b>Sent:</b> Tuesday</p>
    <div style="border-left:solid blue"><p>Here is the first draft.</p>
    <table><tr><td>Jo</td></tr><tr><td>For the team only.</td></tr></table></div>`,
  "Outlook web reply": `<div class="elementToProof">Hello, the meeting room is booked for Friday morning.</div>
    <div id="Signature"><table><tr>${logo}<td><div>Lee</div><div>Office manager</div></td></tr></table></div>
    <div id="divRplyFwdMsg"><b>From:</b> Kim</div><div>Can you book the room?</div>`,
  "Gmail signature": `<div dir="ltr">Hello, here are the corrected pages we discussed last week.
    <div class="gmail_signature"><table><tr>${logo}<td>Max<br>Translator</td></tr></table></div></div>`,
  "Numbers paste": `Hello, here is the holiday rota.<div>Let me know if you need to swap.</div>
    <table><tr><td style="background:silver"><p>Day</p></td><td><p>Who</p></td></tr>
    <tr><td><p>Friday</p></td><td><p>Mo and Lea</p></td></tr></table>`,
  "Word price list":
    draft +
    `<table class="MsoNormalTable" border="0">
    <tr><td><p>Service</p></td><td><p>Unit</p></td><td><p>Price</p></td></tr>
    <tr><td><p>Cleaning</p></td><td><p>Window</p></td><td><p>12</p></td></tr></table>`,
  "Outlook web shift plan": `<div class="elementToProof">Hello, here is the shift plan for next week.</div>
    <table><tr><td><div>Mon</div></td><td><div>Early</div></td><td><div>Lina</div></td></tr>
    <tr><td><div>Tue</div></td><td><div>Late</div></td><td><div>Omar</div></td></tr></table>`,
  "styled wrapper": `<table width="100%"><tr><td style="font:14px Arial;color:#222">${draft}</td></tr></table>`,
  "tournament results":
    draft +
    `<table role="presentation"><tr><td>Place</td><td>Team</td><td>Points</td></tr>
    <tr><td>1</td><td>Riverside</td><td>14</td></tr><tr><td>2</td><td>Hilltop</td><td>11</td></tr></table>`,
  "long disclaimer": `<div>Hello, the draft is attached.</div><table><tr><td style="font:9px Arial;color:gray">
    This message is confidential. Please contact the sender if you received it in error.</td></tr></table>`,
  "German signature": `<p>Guten Tag, vielen Dank für Ihre Nachricht. Wir melden uns bis Ende Woche.</p>
    <table><tr><td>Musterfirma</td></tr><tr><td>Vertrieb</td></tr><tr><td>Musterstadt</td></tr></table>`,
  "Gmail text signature": `<div>Hello, the keys are with the neighbour. See you next week.</div>
    <div class="gmail_signature"><table><tr><td>Kim</td></tr><tr><td>Choir secretary</td></tr></table></div>`,
};

it.each(Object.entries(correspondence))("keeps reader prose for %s mail", async (name, html) => {
  await read(html, "dark", 390);
  expect(await page.locator("iframe").count(), name).toBe(0);
  const line = page.locator(".msg-p,.msg-line").first();
  expect(await line.innerText()).toMatch(/Hello|Guten Tag/);
  expect(await line.evaluate((el) => getComputedStyle(el).fontSize)).toBe("17px");
});

it("fits a single-column newsletter with a wide picture on a phone", async () => {
  await read(
    `<table role="presentation" cellspacing="0" cellpadding="0">
    <tr><td style="font-size:30px">The bakery letter</td></tr>
    <tr><td><img src="cid:bread" width="480" height="200" alt="Bread"></td></tr>
    <tr><td>This month we bake rye sourdough with caraway and learn how to keep a starter alive over the holidays.</td></tr>
    </table>`,
    "light",
    390,
  );
  const g = await page.evaluate(geometry);
  expect(g.framed).toBe(true);
  expect(g.right).toBeLessThanOrEqual(g.column + 1);
  expect(g.scale).toBe(1);
  const picture = await page.frameLocator("iframe").getByRole("img", { name: "Bread" }).boundingBox();
  expect(picture!.width).toBeGreaterThan(300);
  expect(picture!.width / picture!.height).toBeCloseTo(480 / 200, 1);
  expect(g.end).toBeLessThanOrEqual(g.height + 1);
  expect(g.collisions).toEqual([]);
});

const outlookHead = `<html><head><meta name="Generator" content="Microsoft Word 15 (filtered medium)"><style>
  p.MsoNormal{margin:0cm;font-size:11.0pt;font-family:"Calibri",sans-serif}
  @page WordSection1{size:612.0pt 792.0pt;margin:72.0pt 72.0pt 72.0pt 72.0pt}
  div.WordSection1{page:WordSection1}</style></head><body lang="DE-CH"><div class="WordSection1">`;
const gap = '<p class="MsoNormal">&nbsp;</p>';
const logoSignature = `<table class="MsoNormalTable" border="0" cellspacing="0" cellpadding="0"><tr>
  <td width="90" valign="top"><p class="MsoNormal"><img width="72" height="72" src="cid:works" alt="Example Works"></p></td>
  <td valign="top" style="border-left:solid #1f3864 1pt;padding-left:7.5pt">
  <p class="MsoNormal"><b><span style="font-size:10pt;color:#1f3864">Jonas Sample</span></b></p>
  <p class="MsoNormal"><span style="font-size:9pt;color:#595959">Project lead | Example Works Ltd</span></p>
  <p class="MsoNormal"><span style="font-size:9pt;color:#595959">+41 00 000 00 00 | example.invalid</span></p>
  </td></tr></table>`;
const legalSignature = `<table class="MsoNormalTable" border="0" cellspacing="0" cellpadding="0"><tr>
  <td width="110" valign="top"><p class="MsoNormal"><img width="96" height="40" src="cid:office" alt="Sample Treuhand"></p></td>
  <td valign="top"><p class="MsoNormal"><b><span style="font-size:10pt;color:#1f3864">Anna Example</span></b></p>
  <p class="MsoNormal"><span style="font-size:9pt;color:#595959">Senior accountant</span></p>
  <p class="MsoNormal"><span style="font-size:9pt;color:#595959">Sample Treuhand AG | Beispielweg 12 | Musterstadt</span></p></td></tr>
  <tr><td colspan="2"><p class="MsoNormal"><span style="font-size:7.5pt;color:#7f7f7f">This message and any attachments are
  confidential and may be legally privileged. If you are not the intended recipient, please tell the sender at once and
  delete it from your system. Sample Treuhand AG accepts no liability for changes made to this message after it was sent.
  </span></p></td></tr></table>`;
const shortNotes = {
  "Outlook note": `${outlookHead}<p class="MsoNormal">Hi Mila,</p>${gap}
    <p class="MsoNormal">thanks, received. I will look at it tomorrow.</p>${gap}
    <p class="MsoNormal">Best,</p>${gap}${logoSignature}</div></body></html>`,
  "Apple Mail note": `<html><body style="overflow-wrap:break-word;line-break:after-white-space">Sounds good, see you then.
    <div><br></div><div><table cellpadding="0" cellspacing="0" style="font:12px Helvetica,Arial,sans-serif;color:#333">
    <tr><td style="padding-right:10px"><img src="cid:portrait" width="48" height="48" alt=""></td>
    <td><b>Pia Example</b><br>Illustrator · example.invalid<br>+33 0 00 00 00 00</td></tr></table></div></body></html>`,
  "German note": `${outlookHead}<p class="MsoNormal">Hallo Herr Sample,</p>${gap}
    <p class="MsoNormal">anbei die unterschriebene Vollmacht. Das Original geht heute per Post raus.</p>${gap}
    <p class="MsoNormal">Freundliche Grüsse</p>${gap}${legalSignature}</div></body></html>`,
};

it.each(Object.entries(shortNotes))(
  "keeps reader prose for a short %s above a longer table signature",
  async (name, html) => {
    await read(html, "dark", 390);
    expect(await page.locator("iframe").count(), name).toBe(0);
    const line = page.locator(".msg-p,.msg-line").first();
    expect(await line.innerText(), name).toMatch(/^(Hi Mila|Sounds good|Hallo Herr Sample)/);
    expect(await line.evaluate((el) => getComputedStyle(el).fontSize), name).toBe("17px");
  },
);

it("keeps a responsive mail at reading size on a phone when only a logo sits in its table", async () => {
  const html = `<div style="max-width:600px;margin:0 auto;font-family:Arial,sans-serif">
    <img src="cid:spring" width="600" height="250" alt="Spring collection">
    <table role="presentation" cellpadding="0" cellspacing="0">
    <tr><td style="padding:12px 0"><img src="cid:shop" width="100" height="24" alt="Example Shop"></td></tr>
    <tr><td style="font-size:22px;color:#222;padding-bottom:8px">The spring collection is here</td></tr>
    <tr><td style="font-size:15px;color:#444;line-height:1.5">Linen shirts, light jackets and the return of the canvas
    tote. Members get early access until Sunday.</td></tr></table></div>`;
  for (const width of [390, 320]) {
    await read(html, "light", width);
    const id = String(width);
    const g = await page.evaluate(geometry);
    expect(g.framed, id).toBe(true);
    expect(g.scale, id).toBe(1);
    const frame = page.frameLocator("iframe");
    expect(await frame.locator("html").getAttribute("data-ohmail-reflow"), id).toBe("1");
    const hero = frame.locator('img[alt="Spring collection"]');
    expect(await hero.evaluate((img) => img.getBoundingClientRect().right), id).toBeLessThanOrEqual(
      g.column + 1,
    );
  }
});

async function expectNoticeFits(scheme: string) {
  const overflow = await page
    .frameLocator("iframe")
    .locator("body, td, th")
    .evaluateAll((items) =>
      items.filter((el) => el.scrollWidth !== el.clientWidth).map((el) => el.scrollWidth - el.clientWidth),
    );
  expect.soft(overflow, scheme).toEqual([]);
}

it("keeps a notice with a long raw link at the sender's type size on a phone", async () => {
  const link = `https://example.invalid/account/verify?token=${"q7vzk2".repeat(16)}`;
  const html = `<table cellpadding="0" cellspacing="0" style="font-family:Arial,sans-serif">
    <tr><td style="padding:16px 0"><img src="cid:service" width="140" height="32" alt="Sample Service"></td></tr>
    <tr><td style="font-size:26px;color:#222;padding-bottom:16px">Confirm your email address</td></tr>
    <tr><td style="font-size:15px;color:#333;padding-bottom:16px">Tap the button below to confirm the address.</td></tr>
    <tr><td style="padding-bottom:16px"><a href="${link}" style="background:#1a73e8;color:#fff;padding:10px 18px">Confirm
    address</a></td></tr>
    <tr><td style="font-size:13px;color:#666">If the button does not work, copy this link into your browser:<br>
    <a href="${link}">${link}</a></td></tr></table>`;
  for (const scheme of ["light", "dark"]) {
    await read(html, scheme, 390);
    const g = await page.evaluate(geometry);
    expect(g.framed, scheme).toBe(true);
    expect(g.scale, scheme).toBe(1);
    const cells = page.frameLocator("iframe").locator("td");
    const borders = await cells.evaluateAll((items) =>
      items.map((cell) => getComputedStyle(cell).borderTopWidth),
    );
    expect(new Set(borders), scheme).toEqual(new Set(["0px"]));
    await expectNoticeFits(scheme);
    const rawLink = cells.last().locator("a");
    const size = await rawLink.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
    expect(size, scheme).toBeGreaterThanOrEqual(15.5);
    const button = cells.nth(3).locator("a");
    expect(await button.evaluate((el) => el.getBoundingClientRect().right), scheme).toBeLessThanOrEqual(
      g.column + 1,
    );
  }
});

it.each([360, 390])("wraps long links and codes inside notice cells at %i px", async (width) => {
  const code = "abcdef".repeat(24);
  const link = `https://example.invalid/confirm/${code}`;
  const html = `<table cellpadding="12" cellspacing="0" style="font-family:Arial,sans-serif">
    <tr><td style="font-size:26px;color:#222">Confirm your email address</td></tr>
    <tr><td>Use this link to confirm the address for your new account.<br>
      <a href="${link}">${link}</a></td></tr>
    <tr><td>Or enter this code:<br>${code}</td></tr></table>`;
  for (const scheme of ["light", "dark"]) {
    await read(html, scheme, width);
    const g = await page.evaluate(geometry);
    expect(g.framed).toBe(true);
    expect(g.scale).toBe(1);
    const frame = page.frameLocator("iframe");
    await expectNoticeFits(scheme);
    expect.soft(g.right, scheme).toBeLessThanOrEqual(g.column);
    const sizes = await frame
      .locator("td, a")
      .evaluateAll((items) => items.map((el) => parseFloat(getComputedStyle(el).fontSize)));
    expect(Math.min(...sizes)).toBeGreaterThanOrEqual(15.5);
  }
});

it("paints a tall newsletter in dark colours without filtering the whole letter", async () => {
  const row = '<tr><td style="height:960px;border:1px solid #333">Weekly report</td></tr>';
  const html = `<table width="1000">${row.repeat(20)}</table>`;
  await read(html, "dark", 1280);
  const body = page.frameLocator("iframe").locator("body");
  expect(await body.evaluate(el => el.offsetWidth * el.offsetHeight)).toBeGreaterThan(17_000_000);
  expect(await body.evaluate(el => getComputedStyle(el).filter)).toBe("none");
  expect(await body.evaluate(el => getComputedStyle(el).backgroundColor)).toBe("rgb(27, 27, 27)");
  expect(await body.locator("td").first().evaluate(el => getComputedStyle(el).color)).toBe("rgb(228, 228, 228)");
  const burst = await page.locator("iframe").evaluate(async frame => {
    const port = frame.closest(".oh-sheet-scroll")!;
    const wheel = (deltaY: number) => frame.dispatchEvent(new WheelEvent("wheel", { deltaY, cancelable: true, bubbles: true }));
    const elsewhere = port.dispatchEvent(new WheelEvent("wheel", { deltaY: 900, cancelable: true }));
    const native = wheel(100);
    const from = port.scrollTop;
    const fast = wheel(900);
    wheel(900);
    const paint = () => new Promise(resolve => requestAnimationFrame(resolve));
    await paint();
    const first = port.scrollTop - from;
    for (let i = 0; i < 12; i++) await paint();
    return { elsewhere, native, fast, first, total: port.scrollTop - from };
  });
  expect(burst.elsewhere).toBe(true);
  expect(burst.native).toBe(true);
  expect(burst.fast).toBe(false);
  expect(burst.first).toBeGreaterThan(0);
  expect(burst.first).toBeLessThan(900);
  expect(burst.total).toBe(1800);
  await read(html, "light", 1280);
  expect(await body.locator("td").first().evaluate(el => getComputedStyle(el).color)).toBe("rgb(27, 27, 27)");
});

it("keeps captions, ink and table edges legible in a large dark letter", async () => {
  const photo = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.getContext("2d")!.fillRect(0, 0, canvas.width, canvas.height);
    return canvas.toDataURL();
  });
  const row = '<tr><td style="height:960px">Weekly report</td></tr>';
  await read(`<table width="1000">${row.repeat(10)}</table>`, "dark", 1280);
  const body = page.frameLocator("iframe").locator("body");
  await body.evaluate((el, content) => {
    el.querySelector("td")!.innerHTML = content;
    el.querySelector("table")!.style.height = "19000px";
  }, `
    <div style="background-image:linear-gradient(white,silver);color:navy"><span>Banner</span><strong style="color:maroon">Title</strong></div>
    <div style="background-image:url(${photo});color:white"><b>Caption</b></div>
    <p style="color:oklch(0.2 0 0)">Opening</p>
    <p style="color:lab(10 0 0)">Schedule</p>
    <p style="color:color(display-p3 0.1 0.1 0.1)">Venue</p>
    <p style="-webkit-text-fill-color:#222">Closing</p>
    <p style="box-shadow:0 1px 2px black;text-shadow:0 1px black;outline:1px solid black">Summary</p>
    <table border="1"><tr><td>Total</td></tr></table>
    <a data-ohmail-host="example.invalid" href="https://example.invalid/">Details</a>
  `);
  await expect.poll(() => body.evaluate(el => el.parentElement!.hasAttribute("data-ohmail-flat"))).toBe(true);
  const colour = (selector: string) => body.locator(selector).first().evaluate(el => getComputedStyle(el).color);
  expect.soft(await colour("span")).toBe("rgb(0, 0, 128)");
  expect.soft(await body.locator("strong").evaluate(el => getComputedStyle(el).webkitTextFillColor)).toBe("rgb(128, 0, 0)");
  expect.soft(await colour("b")).toBe("rgb(255, 255, 255)");
  const ink = await body.locator("p").evaluateAll(items => items.map(el => getComputedStyle(el).webkitTextFillColor));
  for (const value of ink.slice(0, 4)) expect.soft(value).toMatch(/^rgb\(2\d\d,/);
  const summary = await body.locator("p").last().evaluate(el => {
    const style = getComputedStyle(el);
    return [style.boxShadow, style.textShadow, style.outlineColor];
  });
  for (const value of summary) expect.soft(value).toContain("rgb(255, 255, 255)");
  const cell = body.locator("table table td");
  expect.soft(await cell.evaluate(el => getComputedStyle(el).borderTopColor)).toBe("rgb(60, 60, 60)");
  const link = body.locator("a");
  await link.focus();
  expect.soft(await link.evaluate(el => getComputedStyle(el, "::after").backgroundColor)).toBe("rgb(27, 27, 27)");
});

it("refreshes the dark palette when the letter width changes", async () => {
  const row = '<tr><td style="height:960px">Weekly report</td></tr>';
  await read(`<table width="1000">${row.repeat(20)}</table>`, "dark", 1280);
  const first = page.frameLocator("iframe").locator("td").first();
  const ink = () => first.evaluate(el => getComputedStyle(el).color);
  expect(await ink()).toBe("rgb(228, 228, 228)");
  await page.locator("iframe").evaluate((frame: HTMLIFrameElement) => {
    const doc = frame.contentDocument!;
    const sheet = doc.createElement("style");
    const width = frame.clientWidth - 100;
    sheet.textContent = `@media (max-width:${width}px){td{color:#444}}`;
    doc.head.append(sheet);
    frame.style.setProperty("width", `${width}px`, "important");
  });
  await expect.poll(ink).toBe("rgb(187, 187, 187)");
});

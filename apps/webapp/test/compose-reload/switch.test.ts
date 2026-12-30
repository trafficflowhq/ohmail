import { storeMessage } from "../_store-fixture.js";
import { chromium, webkit, type Page } from "@playwright/test";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { build } from "esbuild";
import type { OhmailEngine } from "@ohmail/client-engine";
import type { EngineMutation } from "@ohmail/wire";

let html: string;
beforeAll(async () => {
  // Keep software rendering from starting a worker for every core on large Linux hosts.
  vi.stubEnv("LP_NUM_THREADS", "1");
  const bundle = await build({
    entryPoints: ["apps/webapp/test/compose-reload/page.tsx"],
    outdir: "out",
    bundle: true,
    write: false,
    format: "esm",
    platform: "browser",
    conditions: ["ohmail-source"],
    jsx: "automatic",
    loader: { ".woff2": "dataurl" },
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const css = bundle.outputFiles.find((file) => file.path.endsWith(".css"))!.text;
  const js = bundle.outputFiles.find((file) => file.path.endsWith(".js"))!.text;
  html = `<!doctype html><html lang="en"><style>${css}html,body,#root{margin:0;height:100%}</style>
  <body class="today"><div id="root"></div><script type="module">${js.replace(/<\/script/g, "<\\/script")}</script></body></html>`;
});

afterAll(() => vi.unstubAllEnvs());

const people = ["to", "cc", "bcc"] as const;
const address = (name: string) => [name, "example.test"].join("@");
const initial = (id: string) => ({
  id,
  subject: id + " plans",
  body: id + " notes",
  to: address(id),
  cc: address(id + "copy"),
  bcc: address(id + "blind"),
});
type Letter = ReturnType<typeof initial>;
const row = (page: Page, id: string) => page.locator(`.dr-row[data-id="${id}"]`);
const subject = (page: Page) => page.getByLabel("Subject", { exact: true });
const body = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true });

async function check(page: Page, letter: Letter) {
  expect(await subject(page).inputValue()).toBe(letter.subject);
  expect(await body(page).textContent()).toContain(letter.body);
  for (const field of people) {
    const chips = page.locator(`[data-line-id="${field}"] [data-person]`);
    expect(
      await chips.evaluateAll(
        (nodes, value) => nodes.length === 1 && nodes[0]?.getAttribute("data-person")?.includes(value),
        letter[field],
      ),
      field,
    ).toBe(true);
  }
}

async function listed(page: Page, letter: Letter) {
  const item = row(page, letter.id);
  const text = await item.textContent();
  expect(text?.includes(letter.subject), "listed subject").toBe(true);
  expect(text?.includes(letter.body), "listed body").toBe(true);
  for (const field of people) expect(text?.includes(letter[field]), "listed " + field).toBe(true);
}

async function switchTo(page: Page, letter: Letter, keyboard: boolean) {
  const target = row(page, letter.id).locator(".oh-row-open");
  const current = page.locator(".dr-row .oh-row[data-open] .oh-row-open");
  if (keyboard) await current.focus();
  const elapsed = await target.evaluate(
    async (button, { keyboard, letter }) => {
      // Let the outgoing edit reach layout before timing the next press.
      await new Promise<void>((done) => requestAnimationFrame(() => done()));
      const start = performance.now();
      if (keyboard) {
        const active = document.activeElement!;
        const key = active.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING ? "j" : "k";
        active.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
      } else (button as HTMLElement).click();
      // Observe the editor commit directly. Polling only on the next animation frame
      // charges the switch for an entire extra frame when the editor is already ready.
      const visible = () => {
        const title = document.querySelector<HTMLInputElement>(".oh-recipients-subject");
        const message = document.querySelector<HTMLElement>('[contenteditable="true"][role="textbox"]');
        return (
          button.closest(".oh-row")?.hasAttribute("data-open") &&
          title?.value === letter.subject &&
          message?.textContent?.includes(letter.body) &&
          title.getBoundingClientRect().width > 0 &&
          message.getBoundingClientRect().height > 0
        );
      };
      if (!visible())
        await new Promise<void>((resolve, reject) => {
          const observer = new MutationObserver(() => {
            if (!visible()) return;
            observer.disconnect();
            clearTimeout(timeout);
            resolve();
          });
          const timeout = setTimeout(() => {
            observer.disconnect();
            reject(new Error("The next draft did not appear"));
          }, 750);
          observer.observe(document.body, {
            attributes: true,
            childList: true,
            characterData: true,
            subtree: true,
          });
        });
      return performance.now() - start;
    },
    { keyboard, letter },
  );
  expect(elapsed, (keyboard ? "keyboard switch " : "click switch ") + letter.subject).toBeLessThan(100);
  await check(page, letter);
  return elapsed;
}

it.each(["Chromium", "WebKit", "desktop local", "desktop Cloud"])(
  "keeps alternating edits through delayed saves and reload in %s",
  async (surface) => {
    const browser = await (surface === "Chromium" ? chromium : webkit).launch();
    const page = await browser.newPage({ reducedMotion: "reduce" });
    page.setDefaultTimeout(4000);
    const letters = [initial("first"), initial("second")];
    const date = new Date().toISOString();
    const seed = letters.map((letter, index) => ({
      op: "create",
      type: "draft",
      id: letter.id,
      seq: index + 1,
      updatedAt: date,
      entity: {
        ...letter,
        mailboxId: "primary",
        status: "draft",
        createdAt: date,
        updatedAt: date,
        contentRevision: letter.id,
        to: [{ address: letter.to }],
        cc: [{ address: letter.cc }],
        bcc: [{ address: letter.bcc }],
      },
    }));
    let seq = seed.length;
    let release!: () => void;
    const held = new Promise<void>((done) => {
      release = done;
    });
    const order: string[] = [];
    const errors: string[] = [];
    const busy = new Set<string>();
    try {
      await page.route("**/*", (route) => route.fulfill({ contentType: "text/html", body: html }));
      await page.addInitScript(
        ({ seed, surface }) => {
          if (surface.startsWith("desktop")) sessionStorage.setItem("desktop", "yes");
          if (!sessionStorage.getItem("started")) Object.assign(window, { seed });
          sessionStorage.setItem("started", "yes");
        },
        { seed, surface },
      );
      await page.exposeFunction("submit", async (m: EngineMutation) => {
        if (m.kind !== "draft_save" || !m.draftId) {
          errors.push(m.kind);
          return null;
        }
        const id = m.draftId;
        if (busy.has(id)) errors.push("concurrent save");
        busy.add(id);
        if (id === "second") await new Promise((done) => setTimeout(done, 120));
        const item = seed.find((x) => x.id === id)!;
        if (m.ifContentRevision !== item.entity.contentRevision) errors.push("wrong revision");
        const revision = "revision-" + ++seq;
        const updatedAt = new Date().toISOString();
        Object.assign(item.entity, m, { contentRevision: revision, updatedAt });
        busy.delete(id);

        return { changes: [{ ...item, op: "update", seq, updatedAt }], seq, revision };
      });
      await page.goto(
        "https://switch.test/?service=" +
          (surface === "desktop Cloud" ? "managed" : surface === "desktop local" ? "ownComputer" : "self") +
          "#/drafts",
      );
      await row(page, "first").locator(".oh-row-open").click();
      await body(page).waitFor();
      // The engine serializes wire requests. Hold the first receipt on its way back to the editor.
      await page.exposeFunction("receipt", async (id: string) => {
        if (id === "first") await held;
        order.push(id);
      });
      await page.evaluate(() => {
        const { engine, receipt } = window as unknown as {
          engine: OhmailEngine;
          receipt: (id: string) => Promise<void>;
        };
        const mutate = engine.mutate.bind(engine);
        engine.mutate = async (m, opts) => {
          const result = await mutate(m, opts);
          if (m.kind === "draft_save" && m.draftId) await receipt(m.draftId);
          return result;
        };
      });
      const timings: number[] = [];
      let random = 37;
      const choose = () => (random = (random * 16807) % 2147483647) % 2 === 0;
      for (let step = 0; step < 20; step++) {
        const here = letters[step % 2]!,
          next = letters[1 - (step % 2)]!;
        await check(page, here);
        for (const field of people) {
          if (step > 1 && !choose()) continue;
          const input = page.locator(`[data-type="${field}"]`);
          await input.press("Backspace");
          here[field] = address(here.id + field + step);
          await input.fill(here[field]);
          await input.press("Enter");
        }
        here.subject = here.id + " plans " + step;
        if (step % 5 === 0) {
          await subject(page).fill("");
          await subject(page).pressSequentially(here.subject, { delay: 45 });
        } else await subject(page).fill(here.subject);
        if (step < 2 || choose()) {
          here.body = here.id + " notes " + step;
          await body(page).fill(here.body);
        }
        if (step === 0) {
          await expect.poll(() => seed[0]!.entity.subject === here.subject, { timeout: 5000 }).toBe(true);
          here.subject += " now";
          await subject(page).fill(here.subject);
        }
        await listed(page, here);
        timings.push(await switchTo(page, next, step % 3 === 2));
        await listed(page, here);
        if (step === 3) {
          await expect.poll(() => order[0]).toBe("second");
          release();
        }
      }

      console.info(surface, "maximum switch time in ms", Math.max(...timings));
      await expect.poll(() => seed.map((x) => x.entity.subject)).toEqual(letters.map((l) => l.subject));
      expect(errors).toEqual([]);
      for (const item of seed) {
        const letter = letters.find((x) => x.id === item.id)!;
        expect(item.entity.body).toBe(letter.body);
        for (const field of people)
          expect(
            item.entity[field].length === 1 && item.entity[field][0]?.address === letter[field],
            field,
          ).toBe(true);
      }
      await page.reload();
      await body(page).waitFor();
      await row(page, "second").waitFor();
      expect(await page.locator(".dr-row").count()).toBe(2);
      for (const letter of letters) {
        await listed(page, letter);
        await row(page, letter.id).locator(".oh-row-open").click();
        await check(page, letter);
      }
    } finally {
      release();
      await browser.close();
    }
  },
  60000,
);

async function seedNotes(page: Page, sparse = false) {
  await page.addInitScript((sparse) => {
    const date = new Date(0).toISOString();
    Object.assign(window, {
      seed: ["first", "second"].map((id, index) => ({
        op: "create",
        type: "draft",
        id,
        seq: index + 1,
        updatedAt: date,
        entity: {
          id,
          subject: id,
          body: sparse && !index ? null : "notes",
          to: [],
          cc: [],
          bcc: [],
          mailboxId: "primary",
          status: "draft",
          contentRevision: id,
          createdAt: date,
          updatedAt: date,
        },
      })),
    });
  }, sparse);
}

it("saves even when all edited fields match the next row", async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  page.setDefaultTimeout(4000);
  try {
    await page.route("**/*", (route) => route.fulfill({ contentType: "text/html", body: html }));
    await seedNotes(page);
    const saved: string[] = [];
    await page.exposeFunction("submit", (m: EngineMutation) => {
      if (m.kind === "draft_save") saved.push(m.draftId + " " + m.subject);
      return { changes: [], seq: null };
    });
    await page.goto("https://switch.test/#/drafts");
    await row(page, "first").locator(".oh-row-open").click();
    await subject(page).fill("second");
    await row(page, "second").locator(".oh-row-open").click();
    await row(page, "second").locator(".oh-row[data-open]").waitFor();
    await expect.poll(() => saved).toEqual(["first second"]);
    await row(page, "first").locator(".oh-row-open").click();
    expect(await subject(page).inputValue()).toBe("second");
  } finally {
    await browser.close();
  }
}, 15000);

it("recovers the last edit after reload before an earlier save returns", async () => {
  const browser = await chromium.launch();
  const context = await browser.newContext();
  const page = await context.newPage();
  page.setDefaultTimeout(4000);
  try {
    await page.route("**/*", (route) => route.fulfill({ contentType: "text/html", body: html }));
    await seedNotes(page);
    const saved: string[] = [];
    await page.exposeFunction("submit", (m: EngineMutation) => {
      if (m.kind !== "draft_save") return null;
      saved.push(m.draftId + " " + m.subject);
      const date = new Date().toISOString();
      const entity = {
        ...m,
        id: m.draftId,
        status: "draft",
        contentRevision: "new",
        createdAt: date,
        updatedAt: date,
      };
      return {
        changes: [{ op: "update", type: "draft", id: m.draftId, entity, seq: 3, updatedAt: date }],
        revision: "new",
        seq: 3,
      };
    });
    await page.goto("https://switch.test/#/drafts");
    await row(page, "first").locator(".oh-row-open").click();
    await body(page).waitFor();
    await page.evaluate(() => {
      const { engine } = window as unknown as { engine: OhmailEngine };
      const mutate = engine.mutate.bind(engine);
      engine.mutate = (m, opts) => {
        if (m.kind !== "draft_save") return mutate(m, opts);
        Object.assign(window, { saving: true });
        return new Promise<never>(() => {});
      };
    });
    await subject(page).fill("earlier");
    await page.waitForFunction(() => "saving" in window);
    await subject(page).fill("latest");
    await row(page, "second").locator(".oh-row-open").click();
    await row(page, "second").locator(".oh-row[data-open]").waitFor();
    // A new window must not replay an update still owned by a live editor.
    const other = await context.newPage();
    other.setDefaultTimeout(4000);
    await other.route("**/*", (route) => route.fulfill({ contentType: "text/html", body: html }));
    await seedNotes(other);
    let replayed = false;
    await other.exposeFunction("submit", () => {
      replayed = true;
      return null;
    });
    await other.goto(page.url().split("#")[0] + "#/drafts");
    await row(other, "first").locator(".oh-row-open").click();
    await body(other).waitFor();
    expect(await other.locator(".dr-row").count()).toBe(2);
    expect(replayed).toBe(false);
    await other.close();
    await page.reload();
    await expect.poll(() => saved.includes("first latest"), { timeout: 5000 }).toBe(true);
    await row(page, "first").locator(".oh-row-open").click();
    expect(await subject(page).inputValue()).toBe("latest");
  } finally {
    await browser.close();
  }
}, 20000);

it("reopens a previously fetched body without another network read", async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  page.setDefaultTimeout(4000);
  try {
    await page.route("**/*", (route) => route.fulfill({ contentType: "text/html", body: html }));
    await seedNotes(page, true);
    await page.goto("https://switch.test/#/drafts");
    await row(page, "first").waitFor();
    await page.evaluate(() => {
      const { engine } = window as unknown as { engine: OhmailEngine };
      let reads = 0;
      engine.readDraftBody = async (id) => {
        Object.assign(window, { reads: ++reads });
        return { body: "hydrated", html: null, contentRevision: id };
      };
    });
    await row(page, "first").locator(".oh-row-open").click();
    await body(page).waitFor();
    expect(await body(page).textContent()).toContain("hydrated");
    await row(page, "second").locator(".oh-row-open").click();
    await row(page, "second").locator(".oh-row[data-open]").waitFor();
    await row(page, "first").locator(".oh-row-open").click();
    await row(page, "first").locator(".oh-row[data-open]").waitFor();
    expect(await body(page).textContent()).toContain("hydrated");
    expect(await page.evaluate(() => (window as unknown as { reads: number }).reads)).toBe(1);
  } finally {
    await browser.close();
  }
}, 15000);

type SaveDraft = Extract<EngineMutation, { kind: "draft_save" }>;
function changed(m: SaveDraft, seq: number, revision: string) {
  const updatedAt = new Date(Date.now() + seq).toISOString();
  const id = m.draftId!;
  return {
    id,
    type: "draft" as const,
    op: "update" as const,
    updatedAt,
    seq,
    entity: {
      ...m,
      id,
      status: "draft",
      mailboxId: "primary",
      createdAt: updatedAt,
      updatedAt,
      contentRevision: revision,
    },
  };
}

async function withNotes(run: (page: Page, open: () => Promise<void>) => Promise<void>) {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    await page.route("**/*", (route) => route.fulfill({ contentType: "text/html", body: html }));
    await seedNotes(page);
    await run(page, async () => {
      await page.goto("https://switch.test/#/drafts");
      await row(page, "first").waitFor();
    });
  } finally {
    await browser.close();
  }
}
async function openNote(page: Page, id: string) {
  await row(page, id)
    .locator(".oh-row-open")
    .evaluate((button) => (button as HTMLElement).click());
  await row(page, id).locator(".oh-row[data-open]").waitFor();
  await body(page).waitFor();
}

async function appendAndLeave(page: Page, suffix: string) {
  await body(page).click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(suffix.slice(0, -1));
  const elapsed = await page.evaluate(async (last) => {
    const start = performance.now();
    document.execCommand("insertText", false, last);
    await Promise.resolve();
    const next = document.querySelector<HTMLElement>('.dr-row[data-id="second"] .oh-row-open')!;
    const switchedAt = performance.now();
    next.click();
    return switchedAt - start;
  }, suffix.slice(-1));
  expect(elapsed).toBeLessThan(50);
  await row(page, "second").locator(".oh-row[data-open]").waitFor();
}

it("keeps the exact last words typed within fifty milliseconds of switching", async () => {
  await withNotes(async (page, open) => {
    const saved: string[] = [];
    await page.exposeFunction("submit", async (m: SaveDraft) => {
      saved.push(m.body);
      await new Promise((done) => setTimeout(done, 350));
      const revision = "saved-" + saved.length;
      return { changes: [changed(m, saved.length + 2, revision)], seq: saved.length + 2, revision };
    });
    await open();
    await openNote(page, "first");
    const suffix = " including the last words.";
    const full = "notes" + suffix;
    await appendAndLeave(page, suffix);
    await openNote(page, "first");
    expect(await body(page).textContent()).toBe(full);
    await expect.poll(() => saved.at(-1)).toBe(full);
    await expect
      .poll(() =>
        page.evaluate(
          () => (window as unknown as { engine: OhmailEngine }).engine.confirmedDraft("first")?.body,
        ),
      )
      .toBe(full);
    await openNote(page, "second");
    await openNote(page, "first");
    expect(await body(page).textContent()).toBe(full);
    await page.reload();
    await body(page).waitFor();
    await expect.poll(() => body(page).textContent()).toBe(full);
    expect(await row(page, "first").textContent()).toContain(full);
    expect(saved).toEqual([full]);
  });
}, 20000);

it("rejects an older server page arriving after the newer save of the same body", async () => {
  await withNotes(async (page, open) => {
    const saves: SaveDraft[] = [];
    await page.exposeFunction("submit", (m: SaveDraft) => {
      saves.push(m);
      return { changes: [], seq: null, revision: "saved-" + saves.length };
    });
    await open();
    await openNote(page, "first");
    await appendAndLeave(page, " earlier");
    await expect.poll(() => saves.length).toBe(1);
    await openNote(page, "first");
    expect(await body(page).textContent()).toBe("notes earlier");
    await appendAndLeave(page, " and later");
    await expect.poll(() => saves.length).toBe(2);
    const full = "notes earlier and later";
    expect(saves[1]?.body).toBe(full);
    expect(saves[1]?.ifContentRevision).toBe("saved-1");
    await page.evaluate(
      async (change) => {
        const { engine } = window as unknown as { engine: OhmailEngine };
        await engine.store.applyChanges([change]);
        await engine.syncOnce();
      },
      changed(saves[0]!, 3, "saved-1"),
    );
    await openNote(page, "first");
    expect(await body(page).textContent()).toBe(full);
    await page.reload();
    await body(page).waitFor();
    await expect.poll(() => body(page).textContent()).toBe(full);
    expect(saves.map((m) => m.body)).toEqual(["notes earlier", full]);
  });
}, 20000);

async function place(page: Page, name: "drafts" | "ohbox") {
  await page.evaluate((place) => {
    location.hash = "#/" + place;
  }, name);
  await page
    .locator(".dr-row")
    .first()
    .waitFor({ state: name === "drafts" ? "visible" : "detached" });
}
it("keeps three drafts ordered across twenty visits during delayed saves and refresh", async () => {
  await withNotes(async (page, open) => {
    let seq = 2;
    await page.exposeFunction("submit", async (m: SaveDraft) => {
      await new Promise((done) => setTimeout(done, 360));
      const revision = "saved-" + ++seq;
      const change = changed({ ...m, draftId: m.draftId ?? "third" }, seq, revision);
      change.entity.createdAt = new Date(change.id === "third" ? 1 : 0).toISOString();
      return {
        changes: [{ ...change, op: m.draftId ? "update" : "create" }],
        entityId: change.id,
        seq,
        revision,
      };
    });
    await open();
    await page.evaluate(async () => {
      const { engine } = window as unknown as { engine: OhmailEngine };
      await engine.mutate({
        kind: "draft_save",
        draftId: null,
        mailboxId: "primary",
        subject: "third",
        body: "notes",
        to: [],
        cc: [],
        bcc: [],
      });
    });
    await row(page, "third").waitFor();
    const list = page.locator(".dr-row");
    const ids = () => list.evaluateAll((items) => items.map((item) => item.getAttribute("data-id")));
    const order = await ids();
    expect(order).toHaveLength(3);
    await page.evaluate(() => {
      const samples: string[][] = [];
      Object.assign(window, { samples });
      new MutationObserver(() => {
        const rows = [...document.querySelectorAll<HTMLElement>(".dr-row")];
        if (rows.length) samples.push(rows.map((r) => r.dataset.id!));
      }).observe(document.body, { subtree: true, childList: true });
    });
    for (const id of ["first", "second", "third"]) {
      await openNote(page, id);
      await subject(page).fill(id + " edited");
    }
    // Edits move a row to the top. Every intermediate paint still has all
    // three rows, then navigation and delayed replies must preserve that order.
    await place(page, "ohbox");
    const editing = await page.evaluate(() =>
      (window as unknown as { samples: string[][] }).samples.splice(0),
    );
    for (const sample of editing) expect([...sample].sort()).toEqual(["first", "second", "third"]);
    expect(order).toEqual(["third", "second", "first"]);
    await place(page, "drafts");
    expect(await ids()).toEqual(order);
    for (let i = 0; i < 20; i++) {
      await place(page, "ohbox");
      await place(page, "drafts");
      expect(await ids()).toEqual(order);
    }
    await expect.poll(() => seq).toBe(6);
    const samples = await page.evaluate(() => (window as unknown as { samples: string[][] }).samples);
    expect(samples.length).toBeGreaterThanOrEqual(20);
    expect(samples.find((sample) => sample.join() !== order.join())).toBeUndefined();
    await page.reload();
    await list.first().waitFor();
    expect(await ids()).toEqual(order);
    for (const id of order) expect(await row(page, id!).textContent()).toContain(id + " edited");
  });
}, 35000);

type Discard = Extract<EngineMutation, { kind: "draft_discard" }>;
async function discardNote(page: Page, id: string) {
  await row(page, id).hover();
  await row(page, id).getByRole("button", { name: "Discard", exact: true }).click();
  await row(page, id).waitFor({ state: "detached" });
}
function removed(id: string, seq: number) {
  return {
    changes: [{ id, type: "draft", op: "delete", seq, updatedAt: new Date().toISOString(), entity: null }],
    seq,
  };
}

it("keeps two discarded rows hidden across places and reload while saves finish", async () => {
  await withNotes(async (page, open) => {
    const deletes: string[] = [];
    let seq = 2;
    let finish!: () => void;
    const wait = new Promise<void>((resolve) => {
      finish = resolve;
    });
    await page.exposeFunction("submit", async (m: SaveDraft | Discard) => {
      if (m.kind === "draft_save") {
        await wait;
        const revision = "confirmed-" + m.draftId;
        return { changes: [changed(m, ++seq, revision)], seq, revision };
      }
      deletes.push(m.draftId);
      if (m.draftId === "first" && m.ifContentRevision !== "confirmed-first")
        return { refuse: "draft_changed" };
      await new Promise((done) => setTimeout(done, 450));
      return removed(m.draftId, ++seq);
    });
    try {
      await open();
      await openNote(page, "first");
      await appendAndLeave(page, " before deleting");
      await place(page, "ohbox");
      await place(page, "drafts");
      await discardNote(page, "first");
      await discardNote(page, "second");
      await page.evaluate(() => {
        const shown: string[] = [];
        Object.assign(window, { shown });
        new MutationObserver(() => {
          for (const item of document.querySelectorAll<HTMLElement>(".dr-row")) shown.push(item.dataset.id!);
        }).observe(document.body, { subtree: true, childList: true });
      });
      await place(page, "ohbox");
      await page.evaluate(() => {
        location.hash = "#/drafts";
      });
      await page.waitForTimeout(150);
      finish();
      await expect.poll(() => deletes.slice().sort(), { timeout: 12000 }).toEqual(["first", "second"]);
      await page.waitForFunction(
        () => (window as unknown as { engine: OhmailEngine }).engine.store.list("draft").length === 0,
      );
      expect(await page.evaluate(() => (window as unknown as { shown: string[] }).shown)).toEqual([]);
      await page.reload();
      await page.waitForFunction(
        () => (window as unknown as { engine: OhmailEngine }).engine.drainsCompleted() > 0,
      );
      expect(await page.locator(".dr-row").count()).toBe(0);
    } finally {
      finish();
    }
  });
}, 26000);

it("retries a refused discard once for its own saved revision and retires the review", async () => {
  await withNotes(async (page, open) => {
    let attempts = 0;
    let saved: ReturnType<typeof changed> | undefined;
    const guards: string[] = [];
    await page.exposeFunction("submit", async (m: SaveDraft | Discard) => {
      if (m.kind === "draft_save") {
        saved = changed(m, 3, "mine");
        return { changes: [saved], seq: 3, revision: "mine" };
      }
      guards.push(m.ifContentRevision ?? "missing");
      if (++attempts === 1) {
        const newer = new Date(Date.now() + 100).toISOString();
        await page.evaluate(
          async (change) => {
            await (window as unknown as { engine: OhmailEngine }).engine.store.applyChanges([change]);
          },
          { ...saved!, seq: 4, updatedAt: newer, entity: { ...saved!.entity, updatedAt: newer } },
        );
        return { refuse: "draft_changed" };
      }
      return removed(m.draftId, 5);
    });
    await open();
    await openNote(page, "first");
    await appendAndLeave(page, " my text");
    await page.waitForFunction(
      () =>
        (window as unknown as { engine: OhmailEngine }).engine.confirmedDraft("first")?.contentRevision ===
        "mine",
    );
    await place(page, "ohbox");
    await place(page, "drafts");
    await discardNote(page, "first");
    await place(page, "ohbox");
    await expect.poll(() => attempts, { timeout: 12000 }).toBe(2);
    await place(page, "drafts");
    expect(await row(page, "first").count()).toBe(0);
    expect(guards).toEqual(["mine", "mine"]);
    await expect
      .poll(() =>
        page.evaluate(() => (window as unknown as { engine: OhmailEngine }).engine.abandoned().length),
      )
      .toBe(0);
    await page.reload();
    await row(page, "second").waitFor();
    expect(await row(page, "first").count()).toBe(0);
  });
}, 24000);

it("discards an open editor against its pending save and never replays that body", async () => {
  await withNotes(async (page, open) => {
    let finish!: () => void;
    const wait = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const revisions: string[] = [];
    await page.exposeFunction("submit", async (m: SaveDraft | Discard) => {
      if (m.kind === "draft_save") {
        await wait;
        return { changes: [changed(m, 3, "landed")], seq: 3, revision: "landed" };
      }
      revisions.push(m.ifContentRevision ?? "missing");
      return m.ifContentRevision === "landed" ? removed(m.draftId, 4) : { refuse: "draft_changed" };
    });
    try {
      await open();
      await openNote(page, "first");
      await appendAndLeave(page, " then discard");
      await openNote(page, "first");
      await discardNote(page, "first");
      await place(page, "drafts");
      expect(await row(page, "first").count()).toBe(0);
      finish();
      await expect.poll(() => revisions, { timeout: 5000 }).toEqual(["landed"]);
      await page.waitForFunction(
        () => !(window as unknown as { engine: OhmailEngine }).engine.confirmedDraft("first"),
      );
      await page.reload();
      await row(page, "second").waitFor();
      expect(await row(page, "first").count()).toBe(0);
    } finally {
      finish();
    }
  });
}, 20000);

it("marks a refused discard in Drafts through reload and accepts a genuine new revision", async () => {
  await withNotes(async (page, open) => {
    let attempts = 0;
    let latest: ReturnType<typeof changed> | undefined;
    await page.exposeFunction("submit", async (m: SaveDraft | Discard) => {
      if (m.kind === "draft_save") {
        latest = changed(m, 3, "mine");
        return { changes: [latest], seq: 3, revision: "mine" };
      }
      attempts++;
      return { refuse: "draft_changed" };
    });
    await open();
    await openNote(page, "first");
    await appendAndLeave(page, " pending");
    await page.waitForFunction(
      () =>
        (window as unknown as { engine: OhmailEngine }).engine.confirmedDraft("first")?.contentRevision ===
        "mine",
    );
    await place(page, "ohbox");
    await place(page, "drafts");
    await discardNote(page, "first");
    await expect.poll(() => attempts, { timeout: 12000 }).toBe(2);
    await page
      .getByRole("status")
      .filter({ hasText: /Not discarded\. The server did not accept it/ })
      .first()
      .waitFor();
    const refused = row(page, "first");
    await refused.getByRole("alert").waitFor();
    expect(await refused.textContent()).toMatch(/Not discarded\. The server did not accept it/);
    expect(await refused.getByRole("button", { name: "Discard", exact: true }).count()).toBe(1);
    await page.reload();
    await row(page, "second").waitFor();
    await refused.getByRole("alert").waitFor();
    expect(await refused.textContent()).toMatch(/Not discarded\. The server did not accept it/);
    await page.evaluate(
      async (change) => {
        const { engine } = window as unknown as { engine: OhmailEngine };
        await engine.store.applyChanges([change]);
        await engine.syncOnce();
      },
      {
        ...latest!,
        seq: 5,
        entity: { ...latest!.entity, body: "other device", contentRevision: "different" },
      },
    );
    await row(page, "first").waitFor();
    expect(await row(page, "first").textContent()).toContain("other device");
    expect(await refused.textContent()).not.toMatch(/Not discarded\. The server did not accept it/);
    expect(attempts).toBe(2);
  });
}, 26000);

it("puts the last edited draft first even when another one was created later", async () => {
  await withNotes(async (page, open) => {
    await page.exposeFunction("submit", () => null);
    await open();
    const later = {
      kind: "draft_save",
      draftId: "second",
      mailboxId: "primary",
      subject: "recent edit",
      body: "notes",
      to: [],
      cc: [],
      bcc: [],
    } as SaveDraft;
    const newer = changed(later, 3, "edited");
    const earlier = changed({ ...later, draftId: "first", subject: "recent creation" }, 4, "created");
    newer.entity.createdAt = new Date(1).toISOString();
    earlier.entity.createdAt = new Date(2).toISOString();
    earlier.updatedAt = earlier.entity.updatedAt = new Date(3).toISOString();
    await page.evaluate(
      async (changes) => {
        const { engine } = window as unknown as { engine: OhmailEngine };
        await engine.store.applyChanges(changes);
        await engine.syncOnce();
      },
      [earlier, newer],
    );
    await row(page, "second").getByText("recent edit", { exact: true }).first().waitFor();
    expect(await page.locator(".dr-row").first().getAttribute("data-id")).toBe("second");
    await page.reload();
    await row(page, "first").waitFor();
    expect(await page.locator(".dr-row").first().getAttribute("data-id")).toBe("second");
  });
}, 20000);

it("keeps a discarded create hidden under both identities during Undo and a delayed delete", async () => {
  await withNotes(async (page, open) => {
    let created!: () => void, deleted!: () => void;
    const creating = new Promise<void>((resolve) => {
      created = resolve;
    });
    const deleting = new Promise<void>((resolve) => {
      deleted = resolve;
    });
    const discards: string[] = [];
    await page.exposeFunction("submit", async (m: SaveDraft | Discard) => {
      if (m.kind === "draft_save") {
        await creating;
        const change = changed({ ...m, draftId: "landed" }, 3, "saved");
        return { changes: [{ ...change, op: "create" }], entityId: change.id, seq: 3, revision: "saved" };
      }
      discards.push(m.draftId);
      await deleting;
      return removed(m.draftId, 4);
    });
    try {
      await open();
      await page.evaluate(() => {
        const { engine } = window as unknown as { engine: OhmailEngine };
        void engine.mutate({
          kind: "draft_save",
          draftId: null,
          mailboxId: "primary",
          subject: "throwaway",
          body: "new draft",
          to: [],
          cc: [],
          bcc: [],
        });
      });
      const pending = page.locator(".dr-row").filter({ hasText: "throwaway" });
      await pending.waitFor();
      const temp = await pending.getAttribute("data-id");
      const create = await page.evaluate(
        (id) => (window as unknown as { engine: OhmailEngine }).engine.pendingCreateOf(id),
        temp!,
      );
      expect(create).not.toBeNull();
      await discardNote(page, temp!);
      await page.evaluate(() => {
        const seen: boolean[] = [];
        Object.assign(window, { seen });
        new MutationObserver(() => {
          if (
            [...document.querySelectorAll(".dr-row")].some((item) => item.textContent?.includes("throwaway"))
          )
            seen.push(true);
        }).observe(document.body, { subtree: true, childList: true });
      });
      created();
      // The mirror gets the row before the engine publishes the receipt linking the two ids.
      await page.waitForFunction((key) => {
        const { engine } = window as unknown as { engine: OhmailEngine };
        return !!engine.confirmedDraft("landed") && engine.createdDraftOf(key)?.id === "landed";
      }, create!);
      await place(page, "ohbox");
      await place(page, "drafts");
      await expect.poll(() => discards, { timeout: 12000 }).toEqual(["landed"]);
      expect(await pending.count()).toBe(0);
      deleted();
      await page.waitForFunction(
        () => !(window as unknown as { engine: OhmailEngine }).engine.confirmedDraft("landed"),
      );
      expect(await page.evaluate(() => (window as unknown as { seen: boolean[] }).seen)).toEqual([]);
      await page.reload();
      await row(page, "first").waitFor();
      expect(await page.locator(".dr-row").count()).toBe(2);
    } finally {
      created();
      deleted();
    }
  });
}, 30000);

it.each([
  ["Reply", false],
  ["Reply", true],
  ["Reply all", false],
  ["Forward", false],
] as const)("returns to inline words after reload with %s, saved=%s", async (action, saved) => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(4000);
    await page.route("**/*", (route) => route.fulfill({ contentType: "text/html", body: html }));
    const message = storeMessage(1, new Date().toISOString(), {
      mailboxId: "primary",
      cc: [{ name: "Other guest", address: address("guest") }],
    });
    await page.addInitScript((entity) => {
      Object.assign(window, {
        seed: [{ type: "message", op: "create", seq: 1, updatedAt: entity.updatedAt, id: entity.id, entity }],
      });
    }, message);
    let saves = 0;
    await page.exposeFunction("submit", (m: EngineMutation) => {
      if (m.kind !== "draft_save") return null;
      saves++;
      const change = changed({ ...m, draftId: "answer" }, 2, "saved");
      return { changes: [{ ...change, op: "create" }], entityId: change.id, seq: 2, revision: "saved" };
    });
    await page.goto("https://switch.test/#/ohbox/m/" + message.id);
    await page.getByRole("button", { name: action, exact: true }).first().click();
    const editor = page.locator('[contenteditable="true"][role="textbox"]');
    const words = "Friday before noon";
    await editor.fill(words);
    await page.waitForFunction((text) => Object.values(localStorage).some((v) => v.includes(text)), words);
    if (saved)
      await page.waitForFunction(() =>
        (window as unknown as { engine: OhmailEngine }).engine.read().get("draft", "answer"),
      );
    expect(saves).toBe(saved ? 1 : 0);
    await page.reload();
    expect(await editor.textContent()).toContain(words);
    if (action === "Reply all")
      expect(await page.locator(".write-dock").filter({ has: editor }).innerText()).toContain("Other guest");
  } finally {
    await browser.close();
  }
}, 15000);

/** Two tabs of one browser on the same letter, each able to store what the other reads. */
async function onLetter(act: (open: () => Promise<Page>) => Promise<void>) {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext();
    const message = storeMessage(1, new Date().toISOString(), { mailboxId: "primary" });
    await context.route("**/*", (route) => route.fulfill({ contentType: "text/html", body: html }));
    await context.addInitScript((entity) => {
      sessionStorage.setItem("secondMailbox", "1");
      Object.assign(window, {
        seed: [{ type: "message", op: "create", seq: 1, updatedAt: entity.updatedAt, id: entity.id, entity }],
      });
    }, message);
    await context.exposeFunction("submit", () => null);
    await act(async () => {
      const page = await context.newPage();
      page.setDefaultTimeout(4000);
      await page.goto("https://switch.test/#/ohbox/m/" + message.id);
      await page.getByRole("button", { name: "Reply", exact: true }).first().click();
      return page;
    });
  } finally {
    await browser.close();
  }
}
const inline = (page: Page) => page.locator('[contenteditable="true"][role="textbox"]');
const write = async (page: Page, words: string) => {
  await inline(page).fill(words);
  await page.waitForFunction((text) => Object.values(localStorage).some((v) => v.includes(text)), words);
};

it("keeps the chosen sender of an open reply through a reload", async () => {
  await onLetter(async (open) => {
    const page = await open();
    const dock = page.locator(".write-dock");
    const sender = (name: string) => dock.getByRole("button", { name: new RegExp("^From " + name + "@") });
    await write(page, "Friday before noon");
    await dock.getByRole("button", { name: "Change recipients" }).click();
    await sender("writer").click();
    await page.getByRole("menuitemradio", { name: /studio@/ }).click();
    await sender("studio").waitFor();
    await page.reload();
    await inline(page).waitFor();
    expect(await inline(page).textContent()).toContain("Friday before noon");
    if ((await sender("studio").count()) === 0)
      await dock.getByRole("button", { name: "Change recipients" }).click();
    await sender("studio").waitFor();
  });
}, 15000);

it("does not open the words of another tab after a reload", async () => {
  await onLetter(async (open) => {
    const [mine, other] = [await open(), await open()];
    await write(mine, "Friday before noon");
    await write(other, "Monday is better");
    await mine.reload();
    await mine.getByRole("button", { name: "Reply", exact: true }).first().waitFor();
    await mine.waitForTimeout(400);
    expect(await inline(mine).count()).toBe(0);
    await other.reload();
    await inline(other).waitFor();
    expect(await inline(other).textContent()).toContain("Monday is better");
  });
}, 15000);

it.each([
  ["other words", "Monday is better"],
  ["the same words, formatted", "Friday before noon"],
])("does not send another tab's words to the people of this one: %s", async (_, theirs) => {
  await onLetter(async (open) => {
    const [mine, other] = [await open(), await open()];
    await write(mine, "Friday before noon");
    // The store takes the other tab's words and refuses the people beside them.
    await other.evaluate(() => {
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key: string, value: string) {
        if (this === localStorage && key.includes("replymeta")) throw new DOMException("full", "QuotaExceededError");
        set.call(this, key, value);
      };
    });
    await write(other, theirs);
    await inline(other).press("ControlOrMeta+a");
    await inline(other).press("ControlOrMeta+b");
    await other.waitForFunction(() => Object.values(localStorage).some((v) => v.includes("strong")));
    await mine.reload();
    await mine.getByRole("button", { name: "Reply", exact: true }).first().waitFor();
    await mine.waitForTimeout(400);
    expect(await inline(mine).count()).toBe(0);
  });
}, 15000);

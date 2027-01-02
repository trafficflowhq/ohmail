import type { Browser, BrowserContext, Locator, Page, Request } from "@playwright/test";
import { ACTS, announcedKey, type ActId } from "../vocabulary/acts.js";
import { say, wordsWithDot, type Language } from "../vocabulary/catalogue.js";
import type { ControlId } from "../vocabulary/controls.js";
import { control } from "../vocabulary/index.js";
import { PLACES, type AriaRole, type Place, type PlaceId } from "../vocabulary/places.js";
import { LOOPBACK, type Found, type NativeActId, type Person, type Size, type Spoken } from "./seam.js";

/**
 * THE SEAM OVER A PLAYWRIGHT PAGE. Every window that has one is driven here: the web bench's Chromium, the
 * stack's, and the phone's web view reached over its debugging socket. A control is found by its role and its
 * whole name, inside what the vocabulary says it is inside.
 */

/** The window at each size class: the frame's own lines fall between them (`guards.test.ts` holds them). */
export const VIEWPORTS: Readonly<Record<Size, { width: number; height: number }>> = {
  expanded: { width: 1440, height: 900 },
  medium: { width: 719, height: 900 },
  compact: { width: 390, height: 844 },
};

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * An address as a message may print it: the path, and the hash only when it is one of the app's own routes
 * (`#/…`). Any other hash can be a credential handed over in the address (an invite's token, a pairing
 * code), and a failing journey's message goes into a public log.
 */
export function shown(url: string): string {
  const u = new URL(url);
  return `${u.pathname}${u.hash.startsWith("#/") ? u.hash : u.hash === "" ? "" : "#…"}`;
}

/** The one script `holdSettingsScript` holds. */
const SETTINGS_SCRIPT = /^\/_next\/static\/chunks\/mail-settings-menu\.[a-f0-9]+\.js$/;

export class PlaywrightPerson implements Person {
  private readonly errors: { message: string; path?: string }[] = [];
  private readonly outside: string[] = [];
  private readonly asked: string[] = [];
  private readonly tabs: PlaywrightPerson[] = [];
  private settingsLoad: { requested: boolean; disconnect: () => void } | undefined;
  private readonly unanswered = new Set<Request>();
  /** The language the app speaks to this person; English until they choose another (`speak`). */
  lang: Language;
  constructor(readonly page: Page, readonly context: BrowserContext, private readonly origin: string, private readonly base: string, lang: Language) {
    this.lang = lang;
    page.on("pageerror", (e) => { this.errors.push({ message: `page error: ${String(e)}` }); });
    page.on("console", (m) => {
      if (m.type() !== "error") return;
      const url = URL.parse(m.location().url);
      this.errors.push({
        message: `console: ${m.text()}`,
        path: url?.protocol === "http:" || url?.protocol === "https:" ? url.pathname : undefined,
      });
    });
    page.on("request", (request) => { this.unanswered.add(request); });
    page.on("requestfinished", (request) => { this.unanswered.delete(request); });
    page.on("requestfailed", (request) => { this.unanswered.delete(request); });
    page.on("response", (response) => {
      // The browser never says a kept-alive write finished; its answer's head is the server's word.
      if (response.request().resourceType() === "fetch") this.unanswered.delete(response.request());
      const status = response.status();
      if (status < 400) return;
      this.errors.push({
        message: `http response with a status of ${status}: ${response.request().method()}`,
        path: new URL(response.url()).pathname,
      });
    });
  }

  /** Choose the app's language as a person does: Settings, General, the language's own radio. */
  async speak(lang: Language): Promise<void> {
    if (lang === this.lang) return;
    await this.arrive("settings-general");
    await this.act("press", `language-${lang}`);
    this.lang = lang;
    await this.here("settings-general");
  }

  /** Every request made so far is answered, and those the answers led to; the held Settings script aside. */
  private async settled(): Promise<void> {
    let quietSince = Date.now();
    await this.until(async () => {
      if ([...this.unanswered].some((request) => !SETTINGS_SCRIPT.test(new URL(request.url()).pathname))) quietSince = Date.now();
      return Date.now() - quietSince > 500;
    }, "this window's requests to settle", 20_000);
  }

  async leaveBeforePaint(words: string): Promise<void> {
    await this.page.addInitScript((words) => {
      const watch = new MutationObserver(() => {
        if (!document.body?.innerText.includes(words)) return;
        watch.disconnect();
        location.replace("about:blank");
      });
      watch.observe(document, { childList: true, subtree: true });
    }, words);
    await this.front();
    await this.page.waitForURL("about:blank", { timeout: 10_000 });
    await this.closeTab();
  }

  async disconnectAtSendCheck(): Promise<void> {
    let offline = false;
    await this.page.route("**/*", async (route) => {
      if (route.request().url().endsWith("/send-attempt")) {
        // Hold the check until the front door has its script, then disconnect before any answer.
        await this.here("ohbox", 10_000);
        offline = true;
        await this.context.setOffline(true);
      }
      if (offline) await route.abort("internetdisconnected");
      else await route.fallback();
    });
    await Promise.all([
      this.page.waitForEvent("requestfailed", (request) => request.url().endsWith("/send-attempt")),
      this.front(),
    ]);
  }

  async goOffline(): Promise<void> {
    await this.settled();
    await this.context.setOffline(true);
    // The bench's request fence normally continues local requests.
    await this.page.route("**/*", (route) => route.abort("internetdisconnected"));
  }

  async goOnline(): Promise<void> {
    await this.page.unroute("**/*");
    await this.context.setOffline(false);
  }

  async signalReconnect(): Promise<void> {
    await this.page.evaluate(() => window.dispatchEvent(new Event("online")));
  }

  async closeTab(): Promise<void> {
    if (this.page.isClosed()) return;
    const closed = this.page.waitForEvent("close");
    await this.page.close({ runBeforeUnload: true });
    await closed;
  }

  async restartForNewBuild(): Promise<void> {
    const version = (url: URL) => url.origin === this.origin && url.pathname === "/version";
    // Keep the one-shot answer on the same route chain as the request fence.
    await this.context.route(version, (route) => route.fulfill({ json: { build: "next-fixture-build" } }), { times: 1 });
    await this.page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await Promise.all([this.page.waitForEvent("domcontentloaded"), this.act("press", "reload-update")]);
  }

  async holdSettingsScript(): Promise<void> {
    // The bench may have visited Settings to pick a language. Start with an empty module cache.
    if (this.page.url() !== "about:blank") await this.page.goto("about:blank");
    const cut = Promise.withResolvers<void>();
    const load = { requested: false, disconnect: cut.resolve };
    this.settingsLoad = load;
    // Install the hold before opening the Ohbox, which warms the Settings menu after its first paint.
    await this.page.route((url) => url.origin === this.origin &&
      SETTINGS_SCRIPT.test(url.pathname), async (route) => {
      load.requested = true;
      await cut.promise;
      await route.abort("internetdisconnected");
    });
  }

  async goOfflineWhileOpeningSettings(): Promise<void> {
    const load = this.settingsLoad;
    if (!load) throw new Error("the Settings script hold must be installed before opening the Ohbox");
    const previous = this.page.url();
    try {
      await this.page.goto(`${this.origin}${this.base}${PLACES.settings.route}`, { waitUntil: "commit" });
      await this.until(async () => load.requested, "a Settings script request to be held", 5_000);
      await this.page.getByRole("status").filter({ hasText: say("viewError.loading", {}, this.lang) })
        .first().waitFor({ state: "visible", timeout: 5_000 });
      await this.settled();
      await this.context.setOffline(true);
      await this.page.route("**/*", (route) => route.abort("internetdisconnected"));
      await this.page.goto(previous, { waitUntil: "commit" });
    } finally {
      load.disconnect();
    }
  }

  /** A second tab of the same browser: the same cookies and storage, its own page. */
  async tab(): Promise<PlaywrightPerson> {
    const other = new PlaywrightPerson(await this.context.newPage(), this.context, this.origin, this.base, this.lang);
    other.driven = this.driven;
    this.tabs.push(other);
    return other;
  }

  openWindow(act: ActId, id: ControlId, found?: Found): Promise<PlaywrightPerson> {
    return this.popup(() => this.act(act, id, found));
  }

  async openWindowByShortcut(id?: ControlId, found?: Found): Promise<PlaywrightPerson> {
    if (id !== undefined) {
      const target = await this.located(id, found);
      await this.until(async () => {
        await target.focus();
        return target.evaluate((element) => element === element.ownerDocument.activeElement);
      }, `the ${id} to hold focus`);
      const mod = process.platform === "darwin" ? "Meta" : "Control";
      return this.popup(() => this.page.keyboard.press(`${mod}+Shift+Period`));
    }
    const key = await announcedKey(await this.located("open-window"));
    await this.page.keyboard.press("Escape");
    await this.page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    return this.popup(() => this.page.keyboard.press(key));
  }

  hasFocus(): Promise<boolean> {
    return this.page.evaluate(() => document.hasFocus());
  }

  private async popup(press: () => Promise<void>): Promise<PlaywrightPerson> {
    const [popup] = await Promise.all([this.page.waitForEvent("popup", { timeout: 8_000 }), press()]);
    const other = new PlaywrightPerson(popup, this.context, this.origin, this.base, this.lang);
    this.tabs.push(other);
    return other;
  }

  /** Called by the fence for every request of this person's browser. */
  note(url: string, allowed: boolean): void {
    this.asked.push(url);
    if (!allowed) this.outside.push(`request left the machine: ${url}`);
  }

  /** Every address this browser asked for, the refused ones included. */
  requests(): string[] { return [...this.asked]; }

  /** What breaks the bench's promises: page errors, console errors, requests that tried to leave. */
  problems(tolerated: RegExp[] = []): string[] {
    return [
      ...this.errors
        .filter(({ message }) => !tolerated.some((t) => t.test(message)))
        .map(({ message, path }) => path ? `${message} (${path})` : message),
      ...this.outside,
      ...this.tabs.flatMap((t) => t.problems(tolerated)),
    ];
  }

  private name(id: ControlId, found: Found): string | RegExp | null {
    const c = control(id);
    const from = c.nameFrom ?? "key";
    if (from === "none") return null;
    const text = from === "visible" ? found.named : say(c.key!, found.args ?? {}, this.lang);
    if (text === undefined) throw new Error(`the control ${id} is named by the world: say which one`);
    if (c.searchResult) {
      if (!found.sender) throw new Error("a search result needs its sender and subject");
      return new RegExp(`(?:^|\\s)${escapeRe(found.sender)}\\s+.*?${escapeRe(text)}(?=\\s|$)`);
    }
    if (c.alternateKey) {
      const alternate = say(c.alternateKey, found.args ?? {}, this.lang);
      return new RegExp(`^(?:${escapeRe(text)}|${escapeRe(alternate)})$`);
    }
    if (c.wordmark) return `${c.wordmark} · ${text}`;
    if (c.nameSuffix) return `${text} ${say(c.nameSuffix, {}, this.lang)}`;
    return c.counted ? new RegExp(`^${escapeRe(text)}(?: [0-9][0-9.,'’]*\\+?)?$`) : text;
  }

  /** The control, by role and whole name, inside what the vocabulary says it is inside. */
  private find(id: ControlId, found: Found = {}): Locator {
    const c = control(id);
    const scope = c.within === undefined ? this.page
      : c.within in PLACES ? this.page.getByRole("main") : this.find(c.within);
    const name = this.name(id, found);
    if (c.byLabel && name !== null) return scope.getByLabel(name, { exact: true });
    if (c.disclosure && name !== null) {
      return scope.getByRole(c.role, { name, exact: true, expanded: false })
        .or(scope.getByRole(c.role, { name, exact: true, expanded: true }));
    }
    const all = name === null ? scope.getByRole(c.role) : scope.getByRole(c.role, { name, exact: true });
    return c.outer || c.either ? all.first() : all;
  }

  /** Wait until the control is on screen. What was found stays here: a journey gets nothing back to reach past the seam with. */
  async see(id: ControlId, found: Found = {}, ms = 20_000): Promise<void> {
    await this.located(id, found, ms);
  }

  /** The control once it is on screen, for this driver's own acts and reads. */
  private async located(id: ControlId, found: Found = {}, ms = 20_000): Promise<Locator> {
    const target = this.find(id, found);
    await target.waitFor({ state: "visible", timeout: ms }).catch((e) => {
      throw new Error(`never saw ${id}${found.named ? ` (${found.named})` : ""} on ${shown(this.page.url())}: ${String(e).split("\n")[0]}`);
    });
    return target;
  }

  /** Wait until the control is not on screen. */
  async gone(id: ControlId, found: Found = {}, ms = 20_000): Promise<void> {
    await this.find(id, found).waitFor({ state: "hidden", timeout: ms }).catch(() => {
      throw new Error(`${id}${found.named ? ` (${found.named})` : ""} stayed on screen`);
    });
  }

  /** Is the control on screen now? No waiting: for "it is not offered here". */
  async offered(id: ControlId, found: Found = {}): Promise<boolean> {
    return (await this.find(id, found).count()) > 0 && this.find(id, found).isVisible();
  }

  async act(act: ActId, id: ControlId, found: Found & { value?: string } = {}): Promise<void> {
    const target = await this.located(id, found);
    if ((act === "press" || act === "contextPress" || act === "doublePress") && (id === "conversation" || id === "trash-letter")) {
      // The subject beside the named open button also takes a press on the list item.
      const open = this.page.getByRole("button", { name: this.name(id, found) ?? undefined, exact: true });
      const row = this.page.getByRole("listitem").filter({ has: open });
      return ACTS[act].web(row);
    }
    await ACTS[act].web(target, this.page, found.value);
  }

  async attach(file: { name: string; mimeType: string; buffer: Buffer }): Promise<void> {
    const size = "ATTACHMENT_SIZE";
    const label = escapeRe(say("write.files.attach", { size }, this.lang)).replace(size, ".+");
    const button = this.find("content").getByRole("button", { name: new RegExp(`^${label}$`) });
    const [picker] = await Promise.all([this.page.waitForEvent("filechooser", { timeout: 5_000 }), button.click({ timeout: 5_000 })]);
    await picker.setFiles(file);
  }

  async usesNativeMenu(id: ControlId, found: Found = {}, selectText = false): Promise<boolean> {
    const target = await (await this.located(id, found)).elementHandle();
    if (!target) throw new Error(`the control ${id} was replaced before right-click`);
    try {
      const position = selectText ? await target.evaluate((element) => {
        const selection = element.ownerDocument.getSelection()!;
        selection.selectAllChildren(element);
        const words = selection.getRangeAt(0).getBoundingClientRect();
        const bounds = element.getBoundingClientRect();
        return { x: words.x - bounds.x + words.width / 2, y: words.y - bounds.y + words.height / 2 };
      }) : undefined;
      // Keep the event itself until the real pointer click has finished bubbling through the UI.
      const result = await target.evaluateHandle((element) => {
        const seen: { event?: Event } = {};
        element.addEventListener("contextmenu", (event) => { seen.event = event; }, { capture: true, once: true });
        return seen;
      });
      try {
        await target.click({ button: "right", position });
        return await result.evaluate(({ event }) => {
          if (!event) throw new Error("the control received no right-click");
          return !event.defaultPrevented;
        });
      } finally {
        await result.dispose();
      }
    } finally {
      if (selectText) await target.evaluate((element) => element.ownerDocument.getSelection()?.removeAllRanges());
      await target.dispose();
    }
  }

  async spoken(id: ControlId, found: Found = {}): Promise<Spoken> {
    const target = await this.located(id, found);
    const attr = (n: string): Promise<string | null> => target.getAttribute(n);
    return {
      description: (await attr("aria-description")) ?? "", pressed: await attr("aria-pressed"),
      selected: await attr("aria-selected"), current: await attr("aria-current"),
      expanded: await attr("aria-expanded"), checked: await attr("aria-checked"), disabled: await target.isDisabled(),
      editable: await target.isEditable().catch(() => false),
    };
  }

  /** The words a box holds now. */
  async holds(id: ControlId, found: Found = {}): Promise<string> {
    return (await this.located(id, found)).inputValue();
  }

  /** The words inside the control, as a person reads them. */
  async text(id: ControlId, found: Found = {}): Promise<string> {
    return (await (await this.located(id, found)).innerText()).trim();
  }

  /** The names of the controls of `role` inside `id`, as a screen reader lists them. */
  async listed(id: ControlId, role: AriaRole): Promise<string[]> {
    return (await this.rows(id, role)).map((r) => r.name);
  }

  async listedNow(id: ControlId, role: AriaRole): Promise<string[]> {
    return (await this.rowsIn(this.find(id), role)).map((r) => r.name);
  }

  async rows(id: ControlId, role: AriaRole): Promise<Array<{ name: string; description: string }>> {
    return this.rowsIn(await this.located(id), role);
  }

  /** The controls of `role` inside a list, each with its name and what it says of itself: one look at the list, not one
   *  per row, because a row can change between two. */
  private rowsIn(list: Locator, role: AriaRole): Promise<Array<{ name: string; description: string }>> {
    return list.getByRole(role).evaluateAll((all) =>
      all.map((one) => ({
        name: (one.getAttribute("aria-label") ?? (one as HTMLElement).innerText).trim(),
        description: one.getAttribute("aria-description") ?? "",
      })));
  }

  /** Go to a place and wait for the thing that says you are there. */
  async arrive(place: PlaceId): Promise<void> {
    const p = PLACES[place];
    const url = p.route.startsWith("#") ? `${this.origin}${this.base}${p.route}` : `${this.origin}${p.route}`;
    await this.page.goto(url, { waitUntil: "commit" });
    await this.here(place);
  }

  /** The install's front door, as a person who types its name reaches it. */
  async front(): Promise<void> {
    await this.page.goto(`${this.origin}/`, { waitUntil: "commit" });
  }

  async reload(): Promise<void> {
    await this.page.reload();
  }

  async hearsLanguage(lang: Language): Promise<void> {
    await this.until(async () => await this.page.evaluate(() => document.documentElement.lang) === lang, `the window to declare ${lang}`);
    this.lang = lang;
  }

  async inTag(): Promise<void> {
    await this.until(async () => /^#\/tag\/[^/]+$/.test(new URL(this.page.url()).hash), "a tag's own route");
  }

  async refuseNotificationPrompt(): Promise<void> {
    await this.page.addInitScript(() => {
      if (typeof Notification !== "undefined") {
        Notification.requestPermission = async () => { throw new Error("Demo Settings asked for notification permission"); };
      }
    });
  }

  /** A link handed to this person, opened as they open it. */
  async follow(link: string): Promise<{ status: number | null }> {
    // The browser's own error names the address whole; a link's hash can be its credential (an invite's token).
    const answer = await this.page.goto(link, { waitUntil: "commit" }).catch((e: unknown) => {
      throw new Error(`following ${shown(link)} failed: ${String(e).split("\n")[0]!.replace(/#\S*/g, "#…")}`);
    });
    return { status: answer?.status() ?? null };
  }

  /** Wait for a place's landmark without going anywhere. */
  async here(place: PlaceId, ms = 60_000): Promise<void> {
    const { landmark }: Place = PLACES[place];
    if (place === "gate") {
      const heading = this.page.getByRole("heading", { level: 1 })
        .filter({ has: this.find("login-email") })
        .filter({ has: this.find("login-password") });
      await heading.waitFor({ state: "visible", timeout: ms }).catch(() => {
        throw new Error("the sign-in heading never held both credential fields");
      });
      await this.see("login-continue", {}, ms);
      return;
    }
    const name = say(landmark.key, landmark.args?.(this.lang), this.lang);
    if (place.startsWith("settings-")) {
      const entry = this.find(`menu-${place}`);
      await entry.waitFor({ state: "visible", timeout: ms }).catch(() => { throw new Error(`the Settings menu never listed ${name}`); });
      await this.until(async () => (await entry.getAttribute("aria-current")) === "page", `${name} to be the current section`);
      return;
    }
    const mark = landmark.role === "heading"
      ? this.page.getByRole("heading", { name, exact: true, level: 1 })
      : this.page.getByRole(landmark.role, { name, exact: true });
    await mark.waitFor({ state: "visible", timeout: ms }).catch(() => { throw new Error(`never arrived at ${place}: no ${landmark.role} named ${JSON.stringify(name)}`); });
  }

  /** Wait for the catalogue sentence, or the title and sentence drawn together. */
  async reads(key: string | readonly string[], args: Record<string, string | number> = {}, ms = 20_000): Promise<void> {
    const keys = typeof key === "string" ? [key] : key;
    const sentence = keys.map((part) => say(part, args, this.lang)).join(" ");
    await this.readSentence(String(key), sentence, ms);
  }

  async readsWithDot(key: string, ms = 20_000): Promise<void> {
    await this.readSentence(key, wordsWithDot(key, this.lang), ms);
  }

  private async readSentence(key: string, sentence: string, ms: number): Promise<void> {
    await this.page.getByText(sentence, { exact: true }).first().waitFor({ state: "visible", timeout: ms }).catch(() => {
      throw new Error(`the page never said ${key}: ${JSON.stringify(sentence)}`);
    });
  }

  /** Wait for a sight. Never for time: `sight` is asked until it holds. */
  async until(sight: () => Promise<boolean>, what: string, ms = 20_000): Promise<void> {
    const deadline = Date.now() + ms;
    for (;;) {
      if (await sight().catch(() => false)) return;
      if (Date.now() > deadline) throw new Error(`waited for ${what}, and it never came`);
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  async kept(marks: RegExp): Promise<Record<string, string[]>> {
    const all = await this.page.evaluate(() =>
      Object.fromEntries(Object.keys(localStorage).sort().map((k) => [k, localStorage.getItem(k) ?? ""])));
    const global = new RegExp(marks.source, marks.flags.includes("g") ? marks.flags : `${marks.flags}g`);
    return Object.fromEntries(Object.entries(all).map(([k, v]) => [k, [...new Set(v.match(global) ?? [])].sort()]));
  }

  async withholdDraftBody(subject: string, slow = false): Promise<{ reads: () => number; release: () => void }> {
    const bridge = `${this.origin}/draft-mirror`;
    await this.page.route(bridge, (route) => route.fulfill({ contentType: "text/html", body: "<html></html>" }));
    await this.page.goto(bridge);
    await this.page.evaluate(async (subject) => {
      const name = (await indexedDB.databases()).find((db) => db.name?.startsWith("ohmail-mirror:"))?.name;
      if (!name) throw new Error("The browser mirror is missing");
      await new Promise<void>((resolve, reject) => {
        const open = indexedDB.open(name);
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const transaction = db.transaction("entities", "readwrite");
          transaction.oncomplete = () => { db.close(); resolve(); };
          transaction.onabort = () => { db.close(); reject(transaction.error); };
          const read = transaction.objectStore("entities").openCursor();
          read.onsuccess = () => {
            const cursor = read.result;
            if (!cursor) return;
            const row = cursor.value;
            if (row.type === "draft" && row.entity?.subject === subject) {
              cursor.update({ ...row, entity: { ...row.entity, body: null, html: null, bodyOmitted: "over_page_budget" } });
            }
            cursor.continue();
          };
        };
      });
    }, subject);
    await this.page.unroute(bridge);
    let recoveryCheck = false;
    let bodyReads = 0;
    const gate = Promise.withResolvers<void>();
    await this.page.route(/\/api\/drafts\/[^/?]+(?:\?.*)?$/, async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      if (!recoveryCheck) {
        recoveryCheck = true;
        return route.fallback();
      }
      bodyReads++;
      if (slow) {
        await gate.promise;
        return route.fallback();
      }
      await route.fulfill({ status: 503, json: { error: { code: "unavailable" } } });
    });
    await this.page.route(/\/api\/sync(?:\/|\?|$)/, async (route) => {
      const response = await route.fetch();
      if (!response.ok()) return route.fulfill({ response });
      const json: unknown = await response.json();
      function omit(value: unknown): void {
        if (typeof value !== "object" || value === null) return;
        const record = value as Record<string, unknown>;
        if (record.subject === subject && record.status === "draft" && "contentRevision" in record) {
          record.body = null;
          record.html = null;
          record.bodyOmitted = "over_page_budget";
          return;
        }
        Object.values(record).forEach(omit);
      }
      omit(json);
      await route.fulfill({ response, json });
    });
    return { reads: () => bodyReads, release: gate.resolve };
  }

  async attachFile(name: string, bytes: number): Promise<void> {
    const label = say("write.files.attach", { size: "{size}" }, this.lang);
    const button = this.page.getByRole("button", { name: new RegExp(`^${escapeRe(label).replace("\\{size\\}", ".+")}$`) });
    const [picker] = await Promise.all([this.page.waitForEvent("filechooser"), button.click()]);
    await picker.setFiles({ name, mimeType: "application/octet-stream", buffer: Buffer.alloc(bytes) });
    await this.page.getByRole("button", { name: say("write.files.remove", { filename: name }, this.lang) })
      .waitFor({ state: "visible" });
  }

  async holdMirrorWrites(): Promise<void> {
    await this.page.evaluate(async () => {
      const name = (await indexedDB.databases()).find((db) => db.name?.startsWith("ohmail-mirror:"))?.name;
      if (!name) throw new Error("The browser mirror is missing");
      await new Promise<void>((resolve, reject) => {
        const open = indexedDB.open(name);
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const transaction = db.transaction(["meta", "entities"], "readwrite");
          transaction.onabort = () => db.close();
          transaction.oncomplete = () => db.close();
          const store = transaction.objectStore("meta");
          const keepOpen = (): void => {
            const read = store.get("wait-for-the-tab-to-close");
            read.onsuccess = () => {
              resolve();
              keepOpen();
            };
            read.onerror = () => reject(read.error);
          };
          keepOpen();
        };
      });
    });
  }

  async storedWriting(words: string, draftSubject?: string): Promise<string[]> {
    const other = await this.context.newPage();
    try {
      await other.goto(`${this.origin}/api/hello`, { waitUntil: "commit" });
      return await other.evaluate(async ({ needle, subject }) => {
        const copies = await Promise.all((await indexedDB.databases())
          .filter(({ name }) => name?.startsWith("ohmail-mirror:"))
          .map(({ name }) => new Promise<string[]>((resolve, reject) => {
            const open = indexedDB.open(name!);
            open.onerror = () => reject(open.error);
            open.onsuccess = () => {
              const db = open.result;
              const read = db.transaction("entities").objectStore("entities").getAll();
              read.onerror = () => { db.close(); reject(read.error); };
              read.onsuccess = () => {
                const labels = read.result.flatMap(({ type, entity }) => {
                  if (subject !== undefined && type === "draft" && entity?.subject === subject && entity.status === "sent") {
                    return ["sent-draft"];
                  }
                  if (entity == null || !JSON.stringify(entity).includes(needle)) return [];
                  if (type === "draft" && entity.status === "draft") return ["draft"];
                  if (type === "outbox_entry" || type === "outbox_abandoned") {
                    return [`${type}:${entity.mutation?.kind ?? ""}:${entity.lastError?.code ?? ""}`];
                  }
                  return [];
                });
                db.close();
                resolve(labels);
              };
            };
          })));
        const beforeOutbox = Object.keys(localStorage)
          .filter((key) => key.startsWith("ohmail.send.locks."))
          .flatMap((key) => JSON.parse(localStorage.getItem(key) ?? "[]"))
          .some((row) => row?.beforeOutbox?.mutation?.body?.includes(needle));
        return [...copies.flat(), ...(beforeOutbox ? ["pressed-send"] : [])].sort();
      }, { needle: words, subject: draftSubject });
    } finally {
      await other.close();
    }
  }

  async keep(key: string, value: string): Promise<void> {
    /* Another tab of this browser, on the install's name and on no page of the app (the API's answer to a hello), so
       nothing of the app runs there: it writes the entry and closes, as the tab that left it did. */
    const other = await this.context.newPage();
    try {
      await other.goto(`${this.origin}/api/hello`, { waitUntil: "commit" });
      await other.evaluate(([k, v]) => localStorage.setItem(k!, v!), [key, value]);
    } finally {
      await other.close();
    }
  }

  async shows(words: string): Promise<boolean> {
    return (await this.page.evaluate(() => document.body.innerText)).includes(words);
  }

  /** Set by the bench that opened this browser context with a driven clock. */
  driven = false;

  async pauseClock(): Promise<void> {
    if (!this.driven) throw new Error("this window's clock is not driven: open the person with { clock: \"driven\" }");
    const now = await this.page.evaluate(() => Date.now());
    await this.context.clock.pauseAt(new Date(now + 150));
  }

  async later(ms: number): Promise<void> {
    if (!this.driven) throw new Error("this window's clock is not driven: open the person with { clock: \"driven\" }");
    await this.context.clock.runFor(ms);
  }

  /** The jar this window shares, signed in as an account with the bench's sign-in cookies (`web.ts`). */
  async jarNames(cookies: Parameters<BrowserContext["addCookies"]>[0]): Promise<void> {
    await this.context.addCookies(cookies);
  }

  /** A browser page has no native doors. */
  async native(act: NativeActId): Promise<void> {
    throw new Error(`this bench has no native doors: ${act} is a phone's or a desktop window's`);
  }
}

/**
 * A browser context that cannot leave the machine, and the page that tells on itself. `allow` names the
 * hosts beyond loopback a bench resolves to loopback itself (the stack's foreign name); nothing else passes.
 */
export async function fenced(browser: Browser, o: { origin: string; base: string; lang: Language; allow?: string[]; size?: Size }): Promise<PlaywrightPerson> {
  const context = await browser.newContext({ viewport: VIEWPORTS[o.size ?? "expanded"], locale: "en-US" });
  const page = await context.newPage();
  const person = new PlaywrightPerson(page, context, o.origin, o.base, o.lang);
  await context.route("**/*", (route) => {
    const url = route.request().url();
    const host = url.startsWith("data:") || url.startsWith("blob:") || url.startsWith("about:") ? "localhost" : new URL(url).hostname;
    const allowed = LOOPBACK.has(host) || (o.allow ?? []).includes(host);
    person.note(url, allowed);
    return allowed ? route.continue() : route.abort();
  });
  return person;
}

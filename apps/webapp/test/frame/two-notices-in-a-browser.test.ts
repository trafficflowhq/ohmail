/**
 * THE TWO NOTICES IN A REAL BROWSER: a letter written, sent and refused by the server, while the person stands at
 * the Ohbox list or reads another letter — at 390 by 844 with a finger, at 820, and at 1440. What is written
 * down for each of the six: what is visible at the same time (the frame's report, the notice slot's kept refusal),
 * with its words and its box inside the window; what stands after Open is pressed on each of the visible ones,
 * at once and after nine seconds — with the letter's editor on screen, and after the person leaves the letter.
 * With OHMAIL_NOTICES_PICTURES set to a folder, a picture of each moment goes there.
 *
 * ONE REFUSAL IS SAID ONCE AT ANY MOMENT, AND NEVER TWICE, AND NEVER NOT AT ALL: the walk is watched every
 * 100 ms from the refusal on, and at every instant of it exactly one of the two says the letter did not leave —
 * the frame's report while it stands, the draft's own note when it does not. The one hour the two may be seen
 * together is the report's own fade, and how long that lasts is written down. The only moment where neither
 * says it is the letter's editor on screen, where the editor's own line says it.
 *
 * AND THE EDGES THAT MADE IT WRONG: leaving the letter the moment after Open, a report that replaces the
 * refusal's report, two refusals one after the other under one count, and a frame with no Drafts place.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { chromium, type Locator, type Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { statesPage } from "../../../../packages/app/test/states/build-states.mjs";

type Browser = Awaited<ReturnType<typeof chromium.launch>>;

const PICTURES = process.env.OHMAIL_NOTICES_PICTURES;
/* Loopback, so the page stands in a secure context and `crypto.randomUUID` is there. */
const ORIGIN = "http://127.0.0.1:8907";

/** What the page's walk API is, as the test sees it. */
interface ProbeView {
  ready: boolean;
  composer: { compose: { subject: string; body: string } } | null;
  sends: unknown[];
  go: (place: string, open?: string | null) => void;
  write: (to: string, subject: string, body: string) => Promise<void>;
  send: () => void;
  report: (message: string, options?: { action?: string; onAction?: () => void }) => void;
  reply: (body: string) => Promise<string>;
  watch: () => void;
  samples: () => Sample[];
  snapshot: () => Snapshot;
  place: () => string;
}

/** One thing that says the letter did not leave: its class, its words, and where its box stands. */
interface Speaker {
  cls: string;
  words: string;
  box: { top: number; bottom: number; left: number; right: number };
  checkVisibility: boolean;
  fullyInside: boolean;
  intersects: boolean;
  openButton: boolean;
}

/** One 100 ms sample of the walk, as the page watched it. */
interface Sample {
  ms: number;
  place: string;
  said: { cls: string; leaving: boolean; visible: boolean; open: boolean }[];
  /** The send line's item ids at that instant: what the notice slot had to say. */
  line: string[];
}

/** What the page holds at one instant: the status elements, the send line's items, the rows the drafts keep. */
interface Snapshot {
  statuses: { cls: string; text: string }[];
  line: { id: string; key: string; state: string; row: string | null }[];
  kept: string[];
}

const ROOMS = [
  { name: "390x844", room: "phone", viewport: { width: 390, height: 844 }, finger: true },
  { name: "820", room: "820", viewport: { width: 820, height: 900 }, finger: true },
  { name: "1440", room: "desktop", viewport: { width: 1440, height: 900 }, finger: false },
] as const;

const PLACES = [
  { name: "at-ohbox", place: "ohbox", open: null as string | null },
  { name: "reading-another-letter", place: "ohbox", open: "m1" },
] as const;

let browser: Browser | null = null;
let page: Page | null = null;
let html: Promise<string> | null = null;

beforeAll(async () => {
  if (PICTURES) mkdirSync(PICTURES, { recursive: true });
  html = statesPage("apps/webapp/test/frame/two-notices-page.tsx");
  browser = await chromium.launch();
}, 120_000);

afterAll(async () => {
  await browser?.close();
});

/** The things on the page that say the letter did not leave, with their boxes. */
async function speakers(): Promise<Speaker[]> {
  return page!.evaluate(() => {
    const w = window as unknown as { innerWidth: number; innerHeight: number };
    return [...document.querySelectorAll<HTMLElement>('[role="status"]')]
      .filter((el) => /not sent|weren't sent/i.test(el.textContent ?? ""))
      .map((el) => {
        const r = el.getBoundingClientRect();
        return {
          cls: el.className,
          words: (el.textContent ?? "").trim().slice(0, 140),
          box: { top: r.top, bottom: r.bottom, left: r.left, right: r.right },
          checkVisibility: el.checkVisibility(),
          fullyInside: r.top >= 0 && r.bottom <= w.innerHeight && r.left >= 0 && r.right <= w.innerWidth,
          intersects: r.top < w.innerHeight && r.bottom > 0 && r.left < w.innerWidth && r.right > 0,
          openButton: [...el.querySelectorAll<HTMLButtonElement>("button")].some(
            (b) => (b.textContent ?? "").trim() === "Open",
          ),
        };
      });
  });
}

/** The Open button inside one visible speaker, for the press. */
function openOf(cls: string): Locator {
  return page!.locator(`.${cls.split(" ")[0]} >> role=button[name="Open"]`).first();
}

const say = (s: Sample): string[] => s.said.filter((one) => one.visible).map((one) => one.cls);

/** What the watch saw as one line: when, how many said it, what the send line held, and where the person stood. */
const shape = (samples: readonly Sample[]): string =>
  samples
    .map((s) => `${s.ms}:${say(s).length}${s.line.length > 0 ? `[${s.line.join("+")}]` : ""}@${s.place}`)
    .join(" ");

/** Every instant where two things say the refusal at once, the report's fade included. */
const twice = (samples: readonly Sample[]): Sample[] => samples.filter((s) => say(s).length > 1);

/**
 * Every instant where nothing says the refusal. The letter's editor is not one of them: where it stands on
 * screen its own line says the letter did not leave, so there neither of the two says it a second time.
 */
const mute = (samples: readonly Sample[]): Sample[] =>
  samples.filter((s) => say(s).length === 0 && s.place !== "write");

/** How long the report's own fade stands beside the draft's note: the one hour the two are seen together. */
function fadeTogether(samples: readonly Sample[]): number {
  let ms = 0;
  for (const s of samples) if (say(s).length > 1 && s.said.some((one) => one.leaving)) ms += 100;
  return ms;
}

/** What the page holds now and what the watch has seen: a failure says what it saw, not only that it failed. */
async function seen(): Promise<string> {
  const snapshot = await page!.evaluate(() =>
    (window as unknown as { __probe: ProbeView }).__probe.snapshot(),
  );
  const samples = await page!.evaluate(() =>
    (window as unknown as { __probe: ProbeView }).__probe.samples(),
  );
  return `What stands: ${JSON.stringify(snapshot)} | watched: ${samples
    .map((s) => `${s.ms}:${say(s).length}@${s.place}`)
    .join(" ")}`;
}

interface Row {
  case: string;
  refusal: Speaker[];
  afterOpen: Speaker[];
  afterNineSeconds: Speaker[];
  afterLeaving: Speaker[];
  /** The surface the person stands at in each phase. */
  places: { refusal: string; afterOpen: string; afterNineSeconds: string; afterLeaving: string };
  pressed: string[];
  composerHolds: { subject: string; body: string } | null;
  /** What the watch saw: how many things said it at each instant, and where the person stood. */
  watch: { instants: number; twice: Sample[]; mute: Sample[]; fadeMs: number; shape: string };
}

const table: Row[] = [];

/** One walk: the letter written and sent, the person at their place, the refusal answered, the walk watched. */
async function walk(
  room: (typeof ROOMS)[number],
  place: (typeof PLACES)[number],
  o: { nodrafts?: boolean; label?: string; leaveAtOnce?: boolean } = {},
): Promise<Row> {
  const caseName = o.label ?? `${room.name} ${place.name}`;
  const file = `${caseName.replaceAll(" ", "-")}`;
  const at = async (): Promise<string> =>
    page!.evaluate(() => (window as unknown as { __probe: ProbeView }).__probe.place());
  const context = await browser!.newContext({
    viewport: room.viewport,
    hasTouch: room.finger,
    isMobile: room.finger,
  });
  page = await context.newPage();
  const body = await html!;
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  await page.route(`${ORIGIN}/**`, (r) =>
    r.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body }),
  );
  await page.goto(`${ORIGIN}/?room=${room.room}${o.nodrafts === true ? "&nodrafts=1" : ""}`);
  try {
    await page.waitForFunction(
      () => (window as unknown as { __probe?: ProbeView }).__probe?.composer !== null,
      null,
      { timeout: 20_000 },
    );
  } catch (error) {
    throw new Error(`${caseName}: the page did not stand. ${errors.join(" | ")}`, { cause: error });
  }
  /* The letter, in the composer as the person writes it. */
  await page.evaluate(async () => {
    const probe = (window as unknown as { __probe: ProbeView }).__probe;
    probe.go("write");
  });
  await page.evaluate(() =>
    (window as unknown as { __probe: ProbeView }).__probe.write(
      "colleague@example.invalid",
      "Plans for Friday",
      "Shall we meet at noon?",
    ),
  );
  /* The press, and the person at their place before the answer. */
  await page.evaluate(
    ({ place: where, open }) => {
      const probe = (window as unknown as { __probe: ProbeView }).__probe;
      probe.send();
      probe.go(where, open);
    },
    { place: place.place, open: place.open },
  );
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll<HTMLElement>('[role="status"]')].some((el) =>
        /not sent|weren't sent/i.test(el.textContent ?? ""),
      ),
    null,
    { timeout: 30_000 },
  );
  /* From here on the walk is watched every 100 ms, and never stops until the last read. */
  await page.evaluate(() => (window as unknown as { __probe: ProbeView }).__probe.watch());
  const refusal = await speakers();
  const refusalAt = await at();
  if (PICTURES) await page.screenshot({ path: `${PICTURES}/${file}-1-refusal.png` });
  /* Open is pressed on each of the visible ones. */
  const visible = refusal.filter((s) => s.checkVisibility && s.intersects && s.openButton);
  const pressed: string[] = [];
  for (const s of visible) {
    await openOf(s.cls).click();
    pressed.push(s.cls);
    await page.waitForTimeout(150);
  }
  const afterOpen = await speakers();
  const afterOpenAt = await at();
  if (PICTURES) await page.screenshot({ path: `${PICTURES}/${file}-2-after-open.png` });
  /* The letter's editor stands on screen (Open led to it): nine seconds pass — the report's stand is
     over, and while the editor shows the letter, nothing may say the refusal a second time. Or the
     person leaves the letter at once, the moment after Open. */
  if (o.leaveAtOnce === true) await page.evaluate(() => (window as unknown as { __probe: ProbeView }).__probe.go("ohbox"));
  else await page.waitForTimeout(9000);
  const afterNineSeconds = await speakers();
  const nineSecondsAt = await at();
  if (PICTURES) await page.screenshot({ path: `${PICTURES}/${file}-3-after-nine-seconds.png` });
  /* The person leaves the letter without sending: the editor is gone, and the draft's lasting note
     comes back — no note of a refused letter is swallowed for good. */
  await page.evaluate(() => {
    (window as unknown as { __probe: ProbeView }).__probe.go("ohbox");
  });
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll<HTMLElement>('[role="status"]')].some((el) =>
        /not sent|weren't sent/i.test(el.textContent ?? ""),
      ),
    null,
    { timeout: 10_000 },
  ).catch(async (error: unknown) => {
    throw new Error(`${caseName}: nothing says the refusal after the letter is left. ${await seen()}`, {
      cause: error,
    });
  });
  /* Two seconds after the report is gone: the last of the walk. */
  await page.waitForTimeout(2000);
  const afterLeaving = await speakers();
  const leavingAt = await at();
  if (PICTURES) await page.screenshot({ path: `${PICTURES}/${file}-4-after-leaving.png` });
  const samples = await page.evaluate(() => (window as unknown as { __probe: ProbeView }).__probe.samples());
  const composerHolds = await page.evaluate(() => {
    const probe = (window as unknown as { __probe: ProbeView }).__probe;
    const compose = probe.composer?.compose;
    return compose ? { subject: compose.subject, body: compose.body } : null;
  });
  const row: Row = {
    case: caseName,
    refusal,
    afterOpen,
    afterNineSeconds,
    afterLeaving,
    places: {
      refusal: refusalAt,
      afterOpen: afterOpenAt,
      afterNineSeconds: nineSecondsAt,
      afterLeaving: leavingAt,
    },
    pressed,
    composerHolds,
    watch: {
      instants: samples.length,
      twice: twice(samples),
      mute: mute(samples),
      fadeMs: fadeTogether(samples),
      shape: shape(samples),
    },
  };
  table.push(row);
  expect(errors, `${caseName}: the page said nothing wrong while the walk ran`).toEqual([]);
  await context.close();
  page = null;
  return row;
}

/** One of the six: the refusal is said once, Open ends it, and the note comes back when the letter is left. */
async function six(room: (typeof ROOMS)[number], place: (typeof PLACES)[number]): Promise<void> {
  const caseName = `${room.name} ${place.name}`;
  const row = await walk(room, place);
  expect(
    row.refusal.filter((s) => s.checkVisibility && s.intersects).length,
    `${caseName}: the refusal is not said by exactly one thing at the refusal`,
  ).toBe(1);
  expect(row.afterOpen, `${caseName}: something stands after Open`).toEqual([]);
  expect(
    row.afterNineSeconds,
    `${caseName}: something says the refusal a second time while the letter's editor is on screen`,
  ).toEqual([]);
  const back = row.afterLeaving.filter((s) => s.checkVisibility && s.intersects);
  expect(
    back.length,
    `${caseName}: the draft's lasting note does not come back when the letter is left`,
  ).toBe(1);
  expect(back[0]?.cls, `${caseName}: what comes back is not the draft's own note`).toContain("oh-notice");
  expect(row.watch.twice, `${caseName}: two things say the refusal at once`).toEqual([]);
  expect(row.watch.mute, `${caseName}: nothing says the refusal while the person is away from the editor`).toEqual(
    [],
  );
}

describe("the refusal of one letter in a real browser", () => {
  afterAll(() => {
    if (PICTURES) writeFileSync(`${PICTURES}/table.json`, JSON.stringify(table, null, 1));
  });
  for (const room of ROOMS) {
    for (const place of PLACES) {
      it(`${room.name} ${place.name}: the refusal is said by one thing, Open ends it, and the draft's note comes back when the letter is left`, async () => {
        await six(room, place);
      }, 120_000);
    }
  }

  it("390x844 at-ohbox: leaving the letter the moment after Open, the draft's note is there at once", async () => {
    const row = await walk(ROOMS[0]!, PLACES[0]!, { label: "390x844 leave-at-once", leaveAtOnce: true });
    /* The person is at the editor for a moment and then gone. From the moment they are gone, one thing
       says it at every instant: the report is over, and the draft's note is not held back any more. */
    const away = row.watch.shape.split(" ").filter((one) => !one.endsWith("@write"));
    expect(away.length, "the walk never left the editor").toBeGreaterThan(10);
    const after = row.afterLeaving.filter((s) => s.checkVisibility && s.intersects);
    expect(after.length, `the draft's note is not there after leaving at once. watched: ${row.watch.shape}`).toBe(1);
    expect(after[0]?.cls).toContain("oh-notice");
    expect(row.watch.mute, `an instant where nothing says the refusal. watched: ${row.watch.shape}`).toEqual([]);
    expect(row.watch.twice, `two things say the refusal at once. watched: ${row.watch.shape}`).toEqual([]);
  }, 120_000);

  it("390x844 at-ohbox: a report that replaces the refusal's report lets the draft's note speak at once", async () => {
    const context = await browser!.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    const body = await html!;
    await page.route(`${ORIGIN}/**`, (r) =>
      r.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body }),
    );
    await page.goto(`${ORIGIN}/?room=phone`);
    await page.waitForFunction(
      () => (window as unknown as { __probe?: ProbeView }).__probe?.composer !== null,
      null,
      { timeout: 20_000 },
    );
    await page.evaluate(async () => {
      const probe = (window as unknown as { __probe: ProbeView }).__probe;
      probe.go("write");
      await probe.write("colleague@example.invalid", "Plans for Friday", "Shall we meet at noon?");
      probe.send();
      probe.go("ohbox", null);
    });
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll<HTMLElement>('[role="status"]')].some((el) =>
          /not sent|weren't sent/i.test(el.textContent ?? ""),
        ),
      null,
      { timeout: 30_000 },
    );
    await page.evaluate(() => (window as unknown as { __probe: ProbeView }).__probe.watch());
    /* One second later another act answers: its report takes the place of the refusal's. */
    await page.waitForTimeout(1000);
    await page.evaluate(() =>
      (window as unknown as { __probe: ProbeView }).__probe.report("Moved 1 letter to News", {
        action: "Undo",
        onAction: () => undefined,
      }),
    );
    await page.waitForTimeout(3000);
    const said = await speakers();
    const samples = await page.evaluate(() => (window as unknown as { __probe: ProbeView }).__probe.samples());
    const diagnostic = await seen();
    const row = {
      case: "390x844 report-replaced",
      refusal: [],
      afterOpen: [],
      afterNineSeconds: [],
      afterLeaving: said,
      places: { refusal: "", afterOpen: "", afterNineSeconds: "", afterLeaving: "ohbox" },
      pressed: [],
      composerHolds: null,
      watch: {
        instants: samples.length,
        twice: twice(samples),
        mute: mute(samples),
        fadeMs: fadeTogether(samples),
        shape: shape(samples),
      },
    };
    table.push(row);
    expect(errors, "the page said nothing wrong while the walk ran").toEqual([]);
    await context.close();
    page = null;
    /* The refusal is no longer said by the report, so the draft's note says it — at every instant after
       the other report took its place. */
    expect(said.length, `the draft's note does not speak after its report was replaced. ${diagnostic}`).toBe(1);
    expect(said[0]?.cls).toContain("oh-notice");
    expect(row.watch.mute, `an instant where nothing says the refusal. ${diagnostic}`).toEqual([]);
    expect(row.watch.twice, `two things say the refusal at once. ${diagnostic}`).toEqual([]);
  }, 120_000);

  it("390x844 at-ohbox: two refusals under one count are each let go when its Open is pressed", async () => {
    const context = await browser!.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    const body = await html!;
    await page.route(`${ORIGIN}/**`, (r) =>
      r.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body }),
    );
    await page.goto(`${ORIGIN}/?room=phone`);
    await page.waitForFunction(
      () => (window as unknown as { __probe?: ProbeView }).__probe?.composer !== null,
      null,
      { timeout: 20_000 },
    );
    await page.evaluate(async () => {
      const probe = (window as unknown as { __probe: ProbeView }).__probe;
      probe.go("write");
      await probe.write("colleague@example.invalid", "Plans for Friday", "Shall we meet at noon?");
      probe.send();
      probe.go("ohbox", null);
    });
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll<HTMLElement>('[role="status"]')].some((el) =>
          /not sent|weren't sent/i.test(el.textContent ?? ""),
        ),
      null,
      { timeout: 30_000 },
    );
    await page.evaluate(() => (window as unknown as { __probe: ProbeView }).__probe.watch());
    /* One second later another letter, on another lane, is refused: one report says the two. */
    await page.waitForTimeout(1000);
    const answer = await page.evaluate(() =>
      (window as unknown as { __probe: ProbeView }).__probe.reply("And the reply too"),
    );
    /* The count stands once the second refusal is answered: one report says the two. */
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll<HTMLElement>('[role="status"]')].some(
          (el) => el.classList.contains("oh-report") && /2 messages/.test(el.textContent ?? ""),
        ),
      null,
      { timeout: 15_000 },
    ).catch(async (error: unknown) => {
      throw new Error(`the two refusals are not one count (the reply said "${answer}"): ${await seen()}`, {
        cause: error,
      });
    });
    const every = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('[role="status"]')].map((el) => ({
        cls: el.className,
        words: (el.textContent ?? "").trim().slice(0, 120),
      })),
    );
    const counted = await speakers();
    const report = counted.find((s) => s.cls.includes("oh-report"));
    expect(report, `the count is not said by a report. What stands: ${JSON.stringify(every)}`).toBeTruthy();
    /* Its Open is pressed while both reports still stand: the drafts' own notice says the two. */
    if (report === undefined) throw new Error("the count is not said by a report");
    await openOf(report.cls).click();
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll<HTMLElement>(".oh-notice")].some((el) =>
          /not sent|weren't sent/i.test(el.textContent ?? ""),
        ),
      null,
      { timeout: 10_000 },
    ).catch(async (error: unknown) => {
      throw new Error(`no notice says the two after the count's Open: ${await seen()}`, { cause: error });
    });
    const after = await speakers();
    const samples = await page.evaluate(() => (window as unknown as { __probe: ProbeView }).__probe.samples());
    const row = {
      case: "390x844 two-refusals",
      refusal: counted,
      afterOpen: after,
      afterNineSeconds: [],
      afterLeaving: [],
      places: { refusal: "ohbox", afterOpen: "drafts", afterNineSeconds: "", afterLeaving: "" },
      pressed: report === undefined ? [] : ["oh-report"],
      composerHolds: null,
      watch: {
        instants: samples.length,
        twice: twice(samples),
        mute: mute(samples),
        fadeMs: fadeTogether(samples),
        shape: shape(samples),
      },
    };
    table.push(row);
    expect(errors, "the page said nothing wrong while the walk ran").toEqual([]);
    await context.close();
    page = null;
    /* While the count stands, one thing says the two — and it says both of them. */
    expect(
      counted.filter((s) => s.checkVisibility && s.intersects).length,
      `the count is not said by one thing (the reply said "${answer}"). What stands: ${JSON.stringify(every)}`,
    ).toBe(1);
    expect(counted[0]?.words, "the report that stands does not say the two").toMatch(/2 messages/);
    /* Its Open was pressed: every row that report covered is let go, and the drafts' own notice says the two. */
    expect(
      after.filter((s) => s.checkVisibility && s.intersects).length,
      `the two refusals are not let go together. What stands after Open: ${JSON.stringify(after)} | watched: ${row.watch.shape}`,
    ).toBe(1);
    expect(after[0]?.cls, "what stands after Open is not the drafts' note").toContain("oh-notice");
    expect(after[0]?.words, "the notice does not say the two that were let go").toMatch(/2 messages/);
    expect(row.watch.twice, `two things say one refusal at once. watched: ${row.watch.shape}`).toEqual([]);
  }, 120_000);

  it("390x844 at-ohbox with no Drafts: the refusal is said once, and its row stands once", async () => {
    const row = await walk(ROOMS[0]!, PLACES[0]!, { nodrafts: true, label: "390x844 no-drafts" });
    const watched = `watched: ${row.watch.shape}`;
    expect(
      row.refusal.filter((s) => s.checkVisibility && s.intersects).length,
      `the refusal is not said by exactly one thing. ${watched}`,
    ).toBe(1);
    const back = row.afterLeaving.filter((s) => s.checkVisibility && s.intersects);
    expect(back.length, `the refusal is not said once after Open and leaving. ${watched}`).toBe(1);
    expect(row.watch.twice, `two things say the refusal at once. ${watched}`).toEqual([]);
    expect(row.watch.mute.filter((s) => s.place !== "write"), `an instant where nothing says it. ${watched}`).toEqual(
      [],
    );
  }, 120_000);
});
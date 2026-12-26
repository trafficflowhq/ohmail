/** @vitest-environment jsdom */
/**
 * THE ROOMS, LAID OUT IN A REAL BROWSER. Where the frame stands its columns in each room the design draws, and what a
 * phone draws at its foot while a letter is open. The frame is drawn in jsdom with a reading place whose foot is the
 * kit's action panel (the reader's), then laid out in Chromium under every sheet the product page loads.
 */
import { act, cleanup, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NO_RUN } from "@ohmail/app-logic/screener";
import { BESIDE, modelOf, mountPlace } from "../screener/screener-world.js";
import { renderToStaticMarkup } from "react-dom/server";
import { GeneralPane, generalState } from "../../src/settings/general/index.js";
import { TagsPane, tagsState } from "../../src/settings/tags/index.js";
import { AwayPane, awayStates, AWAY_STATE_RULES } from "../../src/settings/away/index.js";
import { ACTING_WORDS } from "../settings/acting/words.js";
import mailboxesDe from "../../messages/mailboxes.de.json" with { type: "json" };
import mailboxesEn from "../../messages/mailboxes.en.json" with { type: "json" };
import generalDe from "../../messages/settings-general.de.json" with { type: "json" };
import tagsDe from "../../messages/settings-tags.de.json" with { type: "json" };
import settingsDe from "../../messages/settings.de.json" with { type: "json" };
import { Button, Seg } from "@ohmail/ui/base";
import { AccountRow, ActionPanel, BlankColumn, SettingLine, TagLine } from "@ohmail/ui/mail";
import { Frame } from "../../src/frame/Frame.js";
import type { PaneProps, PlaceEntry } from "../../src/frame/contract.js";
import { TextProvider } from "../../src/text/index.js";
import { chromium, entryPageOf, pageOf } from "../support/browser-page.js";
import { fakeHost, NO_ENGINE, type FakeHostInput } from "../support/fake-host.js";
import { fakeAddress, fakeWindow, ROOMS } from "../support/fake-window.js";
import { FRAME_WORDS } from "../support/frame-words.js";
import { letter, mountReader } from "../reader/support/mail.js";

const { away, settings } = settingsDe;

function List(_: PaneProps) {
  return <div style={{ height: 3000 }}>the list</div>;
}
/**
 * A letter, and at its foot the reader's panel: the kit's, at the inset the design gives it on a phone, with the verbs
 * the reader shows there at 390 (the rest behind More: the panel's own fit runs in a script the laid-out page has not).
 */
function Reading({ route }: PaneProps) {
  return (
    <div style={{ position: "relative", flex: "1 1 auto", minHeight: 0 }}>
      <p>{route.open ? `the letter ${route.open}` : "nothing open"}</p>
      {route.open ? (
        <div style={{ position: "absolute", left: "var(--s4)", right: "var(--s4)", bottom: "var(--s4)" }}>
          <ActionPanel
            label="Letter"
            items={[
              { id: "reply", label: "Reply", icon: "reply", kind: "ink", rank: 0 },
              { id: "read", label: "Mark unread", icon: "unread", rank: 0, apart: true },
            ]}
            more={{ label: "More", behind: true }}
          />
        </div>
      ) : null}
    </div>
  );
}
const ohbox: PlaceEntry = {
  id: "ohbox",
  body: "ohbox",
  rail: { group: "main", icon: "ohbox", label: "title" },
  panes: { kind: "columns", List, Reading },
};

/** The frame's markup in a room at an address, with the root's attributes it stamped. */
function drawn(
  room: { width: number; height: number; pointer: "coarse" | "fine" },
  at: string,
  above?: FakeHostInput["above"],
  place = ohbox,
) {
  const { host } = fakeHost({
    engine: NO_ENGINE,
    service: "self",
    scope: "acct-1",
    places: { ohbox: place },
    stages: {},
    window: fakeWindow({ ...room, posture: "flat", reducedMotion: false }),
    address: fakeAddress(at),
    above,
  });
  const { container } = render(
    <TextProvider
      locale="en"
      messages={{ ...FRAME_WORDS.en, ohbox: { title: "Ohbox" } }}
      timeZone="Europe/Zurich"
    >
      <Frame host={host} />
    </TextProvider>,
  );
  const root = [...document.documentElement.attributes].map((a) => `${a.name}="${a.value}"`).join(" ");
  const html = document.body.innerHTML;
  const inner = container.innerHTML;
  act(() => cleanup());
  return { html, root, inner };
}

type Browser = Awaited<ReturnType<typeof chromium.launch>>;
let browser: Browser | null = null;
beforeAll(async () => {
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
  browser = await chromium.launch();
}, 120_000);
afterAll(async () => {
  await browser?.close();
});

async function opened(room: { width: number; height: number; pointer: "coarse" | "fine" }, at: string) {
  const page = await browser!.newPage({ viewport: { width: room.width, height: room.height } });
  await page.setContent(pageOf(drawn(room, at)));
  return page;
}

it("keeps only the beside Mono blank tile's ring outside the reading cell", async () => {
  const blank: PlaceEntry = {
    ...ohbox,
    panes: { kind: "columns", List, Reading: () => <BlankColumn>Nothing open</BlankColumn> },
  };
  const measure = async (
    room: (typeof ROOMS)[keyof typeof ROOMS],
    face: "paper" | "mono",
    place: PlaceEntry,
    at: string,
  ) => {
    const page = await browser!.newPage({ viewport: { width: room.width, height: room.height } });
    try {
      await page.route("**/*", (route) => route.abort());
      await page.setContent(
        pageOf(drawn(room, at, undefined, place)).replace('data-face="paper"', `data-face="${face}"`),
      );
      return await page.evaluate(() => {
        const region = document.querySelector<HTMLElement>(".fr-reading")!;
        const tile = region.querySelector<HTMLElement>(":scope > .oh-blankcolumn");
        const edges = (element: HTMLElement) => {
          const { left, top, right, bottom } = element.getBoundingClientRect();
          return { left, top, right, bottom };
        };
        return {
          region: edges(region),
          over: region.hasAttribute("data-over"),
          tile: tile ? edges(tile) : null,
          ring: tile ? getComputedStyle(tile).boxShadow : null,
        };
      });
    } finally {
      await page.close();
    }
  };

  for (const room of [ROOMS.desktop, ROOMS.fold]) {
    const ordinary = await measure(room, "mono", ohbox, "#/ohbox/m/a1");
    const empty = await measure(room, "mono", blank, "#/ohbox");
    expect(ordinary.over).toBe(false);
    expect(empty.over).toBe(false);
    expect(empty.tile).toEqual(ordinary.region);
    expect(empty.region).toEqual({
      left: ordinary.region.left - 2,
      top: ordinary.region.top - 2,
      right: ordinary.region.right + 2,
      bottom: ordinary.region.bottom,
    });
    expect(empty.ring).toContain("0px 0px 0px 2px");
  }

  const paper = await measure(ROOMS.desktop, "paper", blank, "#/ohbox");
  const phone = await measure(ROOMS.phone, "mono", blank, "#/ohbox/m/a1");
  const paperOrdinary = await measure(ROOMS.desktop, "paper", ohbox, "#/ohbox/m/a1");
  const phoneOrdinary = await measure(ROOMS.phone, "mono", ohbox, "#/ohbox/m/a1");
  expect(paper.over).toBe(false);
  expect(paper.region).toEqual(paperOrdinary.region);
  expect(paper.tile).toEqual(paper.region);
  expect(paper.ring).toBe("none");
  expect(phone.over).toBe(true);
  expect(phone.region).toEqual(phoneOrdinary.region);
  expect(phone.tile).toEqual(phone.region);
  expect(phone.ring).toBe("none");
});

describe("a phone's foot while a letter is open", () => {
  it("390 by 844: every control of the letter's panel is the control under its middle, and no dock is drawn", async () => {
    const page = await opened(ROOMS.phone, "#/ohbox/m/a1");
    const seen = await page.evaluate(() => {
      const panel = document.querySelector('[role="toolbar"][aria-label="Letter"]')!;
      const controls = [...panel.querySelectorAll<HTMLElement>("button:not([hidden])")];
      const hits = controls.map((control) => {
        const r = control.getBoundingClientRect();
        const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
        return {
          name: control.getAttribute("aria-label") ?? control.textContent,
          hit: !!top && control.contains(top),
        };
      });
      const docks = [...document.querySelectorAll('nav[aria-label="Places"]')].filter(
        (nav) => nav.getBoundingClientRect().height > 0,
      );
      return { hits, docks: docks.length };
    });
    await page.close();
    expect(seen.hits.map((h) => h.name)).toEqual(["Reply", "Mark unread", "More"]);
    expect(
      seen.hits.filter((h) => !h.hit).map((h) => h.name),
      "a control stands under the dock",
    ).toEqual([]);
    expect(seen.docks, "a dock is drawn over the letter").toBe(0);
  });

  it("390 by 844: the dock stands at the foot at rest, with no letter open", async () => {
    const page = await opened(ROOMS.phone, "#/ohbox");
    const dock = await page.evaluate(() => {
      const nav = document.querySelector('nav[aria-label="Places"]');
      if (!nav) return null;
      const r = nav.getBoundingClientRect();
      const write = [...nav.querySelectorAll("button")].find((b) => b.getAttribute("aria-label") === "Write");
      const w = write?.getBoundingClientRect();
      const top = w ? document.elementFromPoint(w.x + w.width / 2, w.y + w.height / 2) : null;
      return {
        bottom: Math.round(r.bottom),
        height: Math.round(r.height),
        write: !!write && write.contains(top),
      };
    });
    await page.close();
    expect(dock, "no dock at rest").not.toBeNull();
    expect(dock!.height).toBeGreaterThan(0);
    expect(dock!.bottom).toBe(ROOMS.phone.height - 16);
    expect(dock!.write, "Write is not on screen").toBe(true);
  });

  it("390 by 844: the report's place is over the letter's panel while a letter is open, and over the dock without one", async () => {
    const placed = async (at: string) => {
      const page = await opened(ROOMS.phone, at);
      const seen = await page.evaluate(() => {
        const top = (el: Element | null) => (el ? Math.round(el.getBoundingClientRect().top) : null);
        const report = document.querySelector(".fr-report")!.getBoundingClientRect();
        return {
          /* How far over the window's foot the report's own foot stands. */
          over: Math.round(window.innerHeight - report.bottom),
          foot: Math.round(report.bottom),
          panel: top(document.querySelector('[role="toolbar"][aria-label="Letter"]')),
          dock: top(document.querySelector('nav[aria-label="Places"]')),
        };
      });
      await page.close();
      return seen;
    };
    /* The design's sums at a finger's sizes: s4 + h-m + s3 + s4 with a letter open, s4 + h-xl + s3 over the dock. */
    const open = await placed("#/ohbox/m/a1");
    expect(open.over, "the report's place with a letter open").toBe(16 + 44 + 12 + 16);
    expect(open.panel, "no panel at the letter's foot").not.toBeNull();
    expect(open.foot, "the report lies on the letter's panel").toBeLessThan(open.panel!);
    const closed = await placed("#/ohbox");
    expect(closed.over, "the report's place over the dock").toBe(16 + 56 + 12);
    expect(closed.foot, "the report lies on the dock").toBeLessThan(closed.dock!);
  });
});

/**
 * The columns as the design's reference draws them. Beside the upright rail of an unfolded phone the list runs from x 88
 * (the edge 12, the icon rail 64, the gap 12) to the window's middle less half the gap, never under 300 wide, and the
 * letter takes the rest to the edge. The desktop's and the phone's stand as their references draw them too.
 */
describe("the columns in each room, with a letter open", () => {
  for (const [name, room, list, reading] of [
    ["the unfolded phone upright, 719 wide", ROOMS.fold, { x: 88, width: 300 }, { x: 400, width: 307 }],
    ["the unfolded phone on its side, 841 wide", ROOMS.land, { x: 88, width: 327 }, { x: 427, width: 402 }],
    ["the desktop, 1440 wide", ROOMS.desktop, { x: 256, width: 420 }, { x: 688, width: 740 }],
    [
      "the phone, 390 wide: the letter over the list",
      ROOMS.phone,
      { x: 0, width: 390 },
      { x: 0, width: 390 },
    ],
  ] as const) {
    it(`${name}: the list and the letter stand where the reference draws them`, async () => {
      const page = await opened(room, "#/ohbox/m/a1");
      const columns = await page.evaluate(() => {
        const at = (label: string) => {
          const r = document.querySelector(`section[aria-label="${label}"]`)!.getBoundingClientRect();
          return { x: Math.round(r.x), width: Math.round(r.width) };
        };
        return { list: at("Messages"), reading: at("Reading") };
      });
      await page.close();
      expect(columns).toEqual({ list, reading });
    });
  }
});

/**
 * WHERE TWO COLUMNS BEGIN: at 700 wide, as the design draws it (a rail, a list and a letter at the reader's floor of
 * 320 need about that much). Narrower, one column stands with the dock at its foot: the open Duo, 669 by 951, as its
 * reference draws it, the dock a phone's measure of 440 in the middle of the window's foot.
 */
describe("where two columns begin", () => {
  const room = (width: number, height = 951) => ({ width, height, pointer: "coarse" as const });
  async function laid(width: number, at: string) {
    const page = await opened(room(width), at);
    const seen = await page.evaluate(() => {
      const box = (el: Element | null) => {
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { x: Math.round(r.x), width: Math.round(r.width) };
      };
      const docks = [...document.querySelectorAll('nav[aria-label="Places"]')].map((nav) => {
        const r = nav.getBoundingClientRect();
        /* To the half pixel: the reference lays the dock at 114.5 at 669 wide. */
        return { x: Math.round(r.x * 2) / 2, width: Math.round(r.width), bottom: Math.round(r.bottom) };
      });
      return {
        list: box(document.querySelector('section[aria-label="Messages"]')),
        reading: box(document.querySelector('section[aria-label="Reading"]')),
        docks,
      };
    });
    await page.close();
    return seen;
  }

  it("669 by 951, the open Duo: one column, the dock at the foot in the middle, and the letter over the list", async () => {
    const rest = await laid(669, "#/ohbox");
    expect(rest.list).toEqual({ x: 0, width: 669 });
    expect(rest.reading, "a reading column beside the list").toBeNull();
    expect(rest.docks).toEqual([{ x: 114.5, width: 440, bottom: 951 - 16 }]);
    const open = await laid(669, "#/ohbox/m/a1");
    expect(open.reading).toEqual({ x: 0, width: 669 });
    expect(open.docks, "a dock is drawn over the letter").toEqual([]);
  });

  it("669 by 951: the report keeps a phone's measure with the dock, at rest and with a letter open", async () => {
    const slot = async (width: number, at: string) => {
      const page = await opened(room(width), at);
      const seen = await page.evaluate(() => {
        const r = document.querySelector(".fr-report")!.getBoundingClientRect();
        return { x: Math.round(r.x * 2) / 2, width: Math.round(r.width) };
      });
      await page.close();
      return seen;
    };
    expect(await slot(669, "#/ohbox"), "the report over the dock").toEqual({ x: 114.5, width: 440 });
    expect(await slot(669, "#/ohbox/m/a1"), "the report over the letter's panel").toEqual({
      x: 114.5,
      width: 440,
    });
    /* A phone's own width keeps the report at s4 from each side. */
    expect(await slot(390, "#/ohbox")).toEqual({ x: 16, width: 358 });
  });

  it("699 wide: still one column, the dock at the foot", async () => {
    const rest = await laid(699, "#/ohbox");
    expect(rest.list).toEqual({ x: 0, width: 699 });
    expect(rest.reading).toBeNull();
    expect(rest.docks.map((d) => d.width)).toEqual([440]);
  });

  it("700 wide: two columns beside the upright rail, the list at its floor of 300", async () => {
    const open = await laid(700, "#/ohbox/m/a1");
    expect({ list: open.list, reading: open.reading }).toEqual({
      list: { x: 88, width: 300 },
      reading: { x: 400, width: 288 },
    });
    expect(
      open.docks.map((d) => d.x),
      "the rail stands upright at the edge",
    ).toEqual([12]);
  });
});

describe("an entry that mounts the frame in #root (the desktop window, the paired page)", () => {
  it.each(Object.entries(ROOMS))(
    "%s: the frame's box is the window's, and the document does not scroll",
    async (_name, room) => {
      const page = await browser!.newPage({ viewport: { width: room.width, height: room.height } });
      await page.setContent(entryPageOf(drawn(room, "#/ohbox")));
      const seen = await page.evaluate(() => {
        const frame = document.querySelector(".fr-root")!;
        window.scrollTo(0, 10_000);
        return {
          parent: frame.parentElement!.id,
          frame: frame.getBoundingClientRect().height,
          scrolled: window.scrollY,
        };
      });
      await page.close();
      /* The list here is 3000 high: a frame that grew to it would be as high, and the document would scroll. */
      expect(seen).toEqual({ parent: "root", frame: room.height, scrolled: 0 });
    },
  );
});

/**
 * WHAT A SHELL STANDS ABOVE THE PANES TAKES NO BOX IN THE FRAME'S LAYOUT. A shell's own nodes there are overlays; here
 * it draws the worst it could beside what it is handed: a block in the flow, 200 px tall, and a sheet over the window.
 * In every room each landmark of the frame stands exactly where it stands with nothing above.
 */
describe("what a shell stands above the panes", () => {
  function Above({ children }: { children: ReactNode }) {
    return (
      <>
        {children}
        <div style={{ height: 200 }}>a block in the flow</div>
        <div role="dialog" aria-label="A sheet of the shell" style={{ position: "fixed", inset: 40 }}>
          over the window
        </div>
      </>
    );
  }
  /** Where the frame's landmarks stand: the rail or the dock, the main landmark, the list and the reading column. */
  const landmarks = () =>
    Object.fromEntries(
      ["nav", "main", "section[aria-label='Messages']", "section[aria-label='Reading']"].flatMap((find) =>
        [...document.querySelectorAll(find)].map((el, at) => {
          const box = el.getBoundingClientRect();
          return [
            `${find} ${at}`,
            [box.x, box.y, box.width, box.height].map((n) => Math.round(n * 100) / 100),
          ];
        }),
      ),
    );

  for (const [name, room, at] of [
    ["a phone, a letter open", ROOMS.phone, "#/ohbox/m/a1"],
    ["a phone, at rest", ROOMS.phone, "#/ohbox"],
    ["a fold", ROOMS.fold, "#/ohbox/m/a1"],
    ["the desktop", ROOMS.desktop, "#/ohbox/m/a1"],
  ] as const) {
    it(`${name}: every landmark stands where it stands with nothing above, and the page is no taller`, async () => {
      const measure = async (above?: FakeHostInput["above"]) => {
        const page = await browser!.newPage({ viewport: { width: room.width, height: room.height } });
        await page.setContent(pageOf(drawn(room, at, above)));
        const seen = {
          landmarks: await page.evaluate(landmarks),
          pageHeight: await page.evaluate(() => document.documentElement.scrollHeight),
          sheet: await page.getByRole("dialog", { name: "A sheet of the shell" }).count(),
        };
        await page.close();
        return seen;
      };
      const bare = await measure();
      const under = await measure(Above);
      expect(under.sheet, "the shell's sheet was not drawn").toBe(1);
      expect(Object.keys(bare.landmarks).length, "no landmark was measured").toBeGreaterThan(2);
      expect(under.landmarks).toEqual(bare.landmarks);
      expect(under.pageHeight).toBe(bare.pageHeight);
    });
  }
});

it("adds one spacing token above the first mono letter on desktop and phone", async () => {
  for (const room of ["desktop", "phone"] as const) {
    mountReader({ letters: [letter("m1")], open: "m1", size: room });
    const page = await browser!.newPage({ viewport: ROOMS[room] });
    try {
      await page.setContent(
        pageOf({ html: document.body.innerHTML, root: `data-device="${room}"` }, "", [
          "packages/app/src/reader/column.css",
        ]),
      );
      const [difference, spacing] = await page.locator("[data-read-column] .oh-sheet-run").evaluate((run) => {
        const first = run.querySelector(".oh-message")!;
        const top = () => first.getBoundingClientRect().top - run.getBoundingClientRect().top;
        const paper = top();
        document.documentElement.dataset.face = "mono";
        return [top() - paper, parseFloat(getComputedStyle(run).getPropertyValue("--s3"))];
      });
      expect(difference).toBeCloseTo(spacing);
    } finally {
      await page.close();
      cleanup();
    }
  }
});

it("fades the reduced-motion drawer without travel and keeps drag previews still", async () => {
  const page = await browser!.newPage({ viewport: ROOMS.phone, reducedMotion: "reduce" });
  try {
    await page.setContent(
      pageOf(
        {
          html: '<div class="fr-railsheet"></div><div class="fr-railsheet fr-rail-preview"></div>',
          root: 'data-device="phone" data-rm="1"',
        },
        ".fr-railsheet { animation-play-state: paused }",
        ["packages/tokens/src/design/motion.css"],
      ),
    );
    const [arrived, preview] = await page.locator(".fr-railsheet").evaluateAll((drawers) =>
      drawers.map((drawer) => {
        const effect = drawer.getAnimations()[0]?.effect;
        return effect instanceof KeyframeEffect
          ? {
              duration: effect.getTiming().duration,
              frames: effect.getKeyframes().map(({ opacity, transform }) => ({ opacity, transform })),
            }
          : null;
      }),
    );
    expect(arrived).toEqual({
      duration: 150,
      frames: [
        { opacity: "0", transform: undefined },
        { opacity: "1", transform: undefined },
      ],
    });
    expect(preview).toBeNull();
  } finally {
    await page.close();
  }
});

const refusal = "No AI model is connected, so there is no suggestion. Rules still file your mail.";
const noop = () => {};

it.each([
  { size: 32, text: "ordinary" },
  { size: 10, text: "ordinary" },
  { size: 32, text: "large" },
  { size: 10, text: "large" },
])(
  "keeps the $size-sender refusal reachable above the phone dock with $text text",
  async ({ size, text }) => {
    cleanup();
    mountPlace(modelOf({ flushes: 0 }, { waitingCount: 32 }), {
      room: "phone",
      beside: {
        ...BESIDE,
        suggest: {
          priced: false,
          noAdvice: NO_RUN,
          control: {
            available: 32,
            resuggestable: 0,
            pool: 32,
            sizes: [10, 32],
            size,
            phase: "ready",
            quote: null,
            notice: refusal,
            progress: null,
            open: noop,
            openAgain: noop,
            choose: noop,
            confirm: noop,
            cancel: noop,
          },
        },
      },
    });
    const ask = within(screen.getByRole("dialog"));
    expect(ask.getByRole("button", { name: size === 32 ? "All 32" : "10", pressed: true })).toBeTruthy();
    expect(ask.getByRole("button", { name: /^Suggest for / })).toHaveProperty("disabled", true);
    expect(ask.getByRole("status").textContent).toBe(refusal);
    const page = await browser!.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
    try {
      await page.setContent(
        pageOf(
          { html: document.body.innerHTML, root: 'data-device="phone"' },
          text === "large" ? "html { font-size: 150%; } [role=dialog] p { font-size: 1.5rem; }" : "",
          ["packages/app/src/screener/screener.css"],
        ),
      );
      const notice = page.getByRole("dialog").getByText(refusal);
      const dock = await page.getByRole("navigation", { name: "Places" }).boundingBox();
      expect(dock).not.toBeNull();
      await notice.scrollIntoViewIfNeeded();
      expect(
        await notice.evaluate((node, dockTop) => {
          const range = document.createRange();
          range.selectNodeContents(node);
          return [...range.getClientRects()].every(
            (rect) =>
              rect.bottom <= dockTop &&
              [0.15, 0.5, 0.85].every((part) =>
                node.contains(
                  document.elementFromPoint(rect.left + rect.width * part, rect.top + rect.height / 2),
                ),
              ),
          );
        }, dock!.y),
      ).toBe(true);
    } finally {
      await page.close();
      cleanup();
    }
  },
);

it.each([
  [settings.afterVerb, Object.values(settings.afterVerbChoice)],
  [away.audienceLabel, [away.screenedIn, away.everyone]],
] as const)("keeps every choice inside the phone sheet for %s", async (label, choices) => {
  const page = await browser!.newPage({ viewport: ROOMS.phone });
  try {
    const html = renderToStaticMarkup(
      <div className="oh-root" style={{ width: 300 }}>
        <SettingLine label={label} narrow="under">
          <Seg
            label={label}
            value={choices[0]!}
            fit="tighter"
            options={choices.map((word) => ({ label: word, value: word }))}
          />
        </SettingLine>
      </div>,
    );
    await page.setContent(pageOf({ html, root: 'lang="de" data-touch="1" data-device="phone"' }));
    const row = page.locator(".oh-settingline");
    expect(await row.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    for (const choice of choices) {
      const button = page.getByRole("button", { name: choice });
      expect(await button.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
    }
  } finally {
    await page.close();
  }
});

it("shows the whole new tag hint with the German add action on a phone", async () => {
  const page = await browser!.newPage({ viewport: ROOMS.phone });
  try {
    const html = renderToStaticMarkup(
      <div className="oh-root" style={{ width: 300 }}>
        <TagLine
          hue={150}
          field={{
            label: settings.tagNew,
            placeholder: settings.tagNewPlaceholder,
            value: "",
            onChange() {},
          }}
          acts={
            <Button kind="two" size="s">
              {settings.tagAdd}
            </Button>
          }
        />
      </div>,
    );
    await page.setContent(pageOf({ html, root: 'lang="de" data-touch="1" data-device="phone"' }));
    const clipped = await page.getByRole("textbox").evaluate((input: HTMLInputElement) => {
      input.value = input.placeholder;
      return input.scrollWidth - input.clientWidth;
    });
    expect(clipped).toBeLessThanOrEqual(1);
  } finally {
    await page.close();
  }
});

describe.each(["general", "away", "tags"])("narrow German %s pane", (pane) => {
  it.each([
    [0, 1],
    [1, 1.25],
    [1, 1.5],
  ])("fits the pane with touch %s and zoom %s", async (touch, zoom) => {
    const page = await browser!.newPage({ viewport: ROOMS.phone });
    const model = awayStates({ body: "Montag", date: "Montag", host: "Laptop" }).rest.model;
    const view = render(
      <TextProvider
        locale="de"
        timeZone="Europe/Zurich"
        messages={{ ...ACTING_WORDS.de, ...generalDe, ...tagsDe }}
      >
        <div className="oh-root" style={{ paddingInline: 16 }}>
          {pane === "away" ? (
            <AwayPane model={model} rules={AWAY_STATE_RULES} />
          ) : pane === "tags" ? (
            <TagsPane model={tagsState()} />
          ) : (
            <GeneralPane model={generalState()} />
          )}
        </div>
      </TextProvider>,
    );
    try {
      const root = `lang="de" data-touch="${touch}" data-device="phone" style="zoom:${zoom};--ui-zoom:${zoom}"`;
      await page.setContent(pageOf({ html: view.container.innerHTML, root }));
      if (pane === "tags") {
        const excess = await page
          .locator(".oh-tagline input")
          .first()
          .evaluate((field: HTMLInputElement) => {
            field.value = field.placeholder;
            return field.scrollWidth - field.clientWidth;
          });
        expect(excess).toBeLessThanOrEqual(1);
      } else {
        const choices = page.locator(
          pane === "away"
            ? '.oh-settingline :is(button[aria-pressed], [role="radio"])'
            : ".oh-settingline .oh-seg-item",
        );
        if (pane === "away") {
          expect(await choices.allTextContents()).toEqual(
            expect.arrayContaining([away.screenedIn, away.everyone]),
          );
        }
        expect(await choices.count()).toBeGreaterThan(1);
        for (const button of await choices.all()) {
          const fits = await button.evaluate((el) => {
            const line = el.closest(".oh-settingline")!.getBoundingClientRect();
            // A radio line's press area reaches past the line on purpose: its words are what must fit.
            const box = (el.querySelector(".oh-radioline-word") ?? el).getBoundingClientRect();
            return (
              box.width > 0 &&
              box.left >= line.left - 1 &&
              box.right <= line.right + 1 &&
              el.scrollWidth <= el.clientWidth + 1 &&
              el.scrollHeight <= el.clientHeight + 1
            );
          });
          expect(fits).toBe(true);
        }
        if (pane === "away") {
          const lines = await page
            .getByText(away.title, { exact: true })
            .first()
            .evaluate((el) => {
              const range = document.createRange();
              range.selectNodeContents(el);
              return range.getClientRects().length;
            });
          expect(lines).toBe(1);
        }
      }
    } finally {
      view.unmount();
      await page.close();
    }
  });
});

it("keeps both Auto-reply actions inside the sheet at the largest text size", async () => {
  const page = await browser!.newPage({ viewport: ROOMS.phone });
  const model = awayStates({ body: "Montag", date: "Montag", host: "Laptop" }).unsavedoff.model;
  const view = render(
    <TextProvider locale="de" timeZone="Europe/Zurich" messages={ACTING_WORDS.de}>
      <div className="oh-root" style={{ paddingInline: 8 }}>
        <AwayPane model={model} rules={AWAY_STATE_RULES} discardEdit={() => {}} />
      </div>
    </TextProvider>,
  );
  try {
    await page.setContent(
      pageOf({
        html: view.container.innerHTML,
        root: 'lang="de" data-touch="1" data-device="phone" style="zoom:1.5;--ui-zoom:1.5"',
      }),
    );
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
    for (const name of [away.save, away.leaveDiscard]) {
      const button = page.getByRole("button", { name, exact: true });
      expect(await button.evaluate((el) => el.getBoundingClientRect().right)).toBeLessThanOrEqual(390);
      expect(await button.evaluate((el) => el.getBoundingClientRect().top)).toBeGreaterThanOrEqual(0);
    }
  } finally {
    view.unmount();
    await page.close();
  }
});

it.each([
  ["de", mailboxesDe.mailboxes],
  ["en", mailboxesEn.mailboxes],
] as const)("shows the complete mailbox storage error on the phone in %s", async (lang, words) => {
  const page = await browser!.newPage({ viewport: ROOMS.phone });
  try {
    const html = renderToStaticMarkup(
      <div className="oh-root" style={{ paddingInline: 8 }}>
        <AccountRow
          name="Studio"
          address="Studio"
          facts={[words.err_storage, "412"]}
          state={words.status_error}
          expanded={false}
        />
      </div>,
    );
    await page.setContent(pageOf({ html, root: `lang="${lang}" data-touch="1" data-device="phone"` }));
    const error = page.locator(".oh-accountrow-fact").filter({ hasText: words.err_storage });
    expect(await error.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    expect(words.err_storage).not.toContain("ohmail");
  } finally {
    await page.close();
  }
});

it("gives Away help a touch target on both axes without taking neighbouring taps", async () => {
  const page = await browser!.newPage({ viewport: { width: 884, height: 1104 }, hasTouch: true });
  const model = awayStates({ body: "Montag", date: "Montag", host: "Laptop" }).rest.model;
  const view = render(
    <TextProvider locale="de" timeZone="Europe/Zurich" messages={ACTING_WORDS.de}>
      <div className="oh-root">
        <AwayPane model={model} rules={AWAY_STATE_RULES} />
      </div>
    </TextProvider>,
  );
  try {
    const root = 'lang="de" data-touch="1" data-device="tablet"';
    await page.setContent(
      pageOf({ html: view.container.innerHTML, root }, "", [
        "packages/app/src/settings/away/away-piles-hint.css",
      ]),
    );
    const hits = await page.locator(".away-piles-hint button").evaluate((button) => {
      const r = button.getBoundingClientRect();
      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;
      return Array.from({ length: 24 }, (_, i) => i - 12).every(
        (d) =>
          button.contains(document.elementFromPoint(x + d, y)) &&
          button.contains(document.elementFromPoint(x, y + d)),
      );
    });
    expect(hits).toBe(true);
    for (const choice of await page.locator(".away-piles button[aria-pressed]:enabled").all()) {
      await choice.tap({ trial: true });
    }
  } finally {
    view.unmount();
    await page.close();
  }
});

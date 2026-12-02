/** @vitest-environment jsdom */
/**
 * THE RAIL'S FOLDERS, AS A PERSON SEES THEM. A few folders stand as their tree with nothing that repeats them; past ten
 * at the first level the shelf stands with one line under it that shows every folder in place and then fewer. A
 * folder's own menu stands over the whole window: the rail's places fade at their edges by a mask, which cut the menu
 * at the rail's edge and faded its foot while it was drawn inside them. Drawn in jsdom, laid out in Chromium under
 * every sheet the product page loads.
 */
import type { FolderEntity } from "@ohmail/wire";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createPortal } from "react-dom";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { portalRenderer } from "@ohmail/ui/portal-renderer";
import { Rail } from "@ohmail/ui/mail";
import { FolderRail } from "../../src/folder/index.js";
import { inWords } from "../places/lists-world.js";
import { chromium, pageOf } from "../support/browser-page.js";

type Browser = Awaited<ReturnType<typeof chromium.launch>>;
let browser: Browser | null = null;
beforeAll(async () => {
  browser = await chromium.launch();
}, 120_000);
afterAll(async () => {
  await browser?.close();
});
afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

const folder = (name: string): FolderEntity => ({
  id: `mb:${name}`,
  name,
  mailboxId: "mb",
  mailbox: "mb@ex.example",
});
const FEW = ["Archive", "Family", "Newsletters", "Projects", "Receipts", "Travel", "Travel/test", "test"].map(
  folder,
);
const MANY = [
  ...["Archive", "Banking", "Books", "Car", "Family", "Health", "Home", "Insurance", "Music", "Newsletters"],
  ...["Photos", "Projects", "Receipts", "test", "Travel", "Travel/test", "Work"],
].map(folder);

/** The rail of the product with its Folders group, in the window's overlay layer as the browser entry has it. */
function drawRail(folders: readonly FolderEntity[]) {
  render(
    inWords(
      <portalRenderer.Provider value={createPortal}>
        <div className="oh-root" style={{ position: "fixed", inset: 0, display: "flex" }}>
          <Rail
            label="Places"
            groups={[
              <FolderRail
                key="folders"
                folders={folders}
                messages={[]}
                shelf={{ pinned: [], recent: [], pin: () => {}, unpin: () => {} }}
                open={null}
                go={() => {}}
                drag={null}
              />,
            ]}
          />
        </div>
      </portalRenderer.Provider>,
    ),
  );
}

async function laidOut<T>(read: () => T, room = { width: 1440, height: 900 }): Promise<T> {
  await act(async () => {});
  const html = document.body.innerHTML;
  const tab = await browser!.newPage({ viewport: room });
  try {
    await tab.setContent(
      pageOf({ html, root: 'data-face="paper" data-scheme="light" data-device="desktop"' }),
    );
    /* A rail too long for its window fades its foot, as the rail says once it has measured itself. */
    await tab.evaluate(() => document.querySelector(".oh-rail-scroll")?.setAttribute("data-clip", "both"));
    return await tab.evaluate(read);
  } finally {
    await tab.close();
  }
}

/** Every folder line the rail draws in sight, by its name, and the lines that show all of them or fewer. */
function railLines() {
  const shown = (el: Element) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden";
  };
  const names = [...document.querySelectorAll(".oh-foldershelf .oh-railentry")].filter(shown).map((el) => ({
    name: el.querySelector(".oh-railentry-name")?.textContent ?? "",
    box: el.getBoundingClientRect(),
  }));
  return names.map(({ name, box }) => ({ name, top: box.top, bottom: box.bottom }));
}

describe("the rail's folders in a browser", () => {
  it("lists a few folders as their tree, each once, with no line that repeats them", async () => {
    drawRail(FEW);
    fireEvent.click(screen.getByRole("button", { name: "Expand Travel" }));
    const lines = await laidOut(railLines);
    expect(lines.map((l) => l.name)).toEqual([
      "Folders",
      "Archive",
      "Family",
      "Newsletters",
      "Projects",
      "Receipts",
      "test",
      "Travel",
      "test",
    ]);
    // Each folder shows its sign, as on the shelf; a branch shows its chevron in the sign's place.
    const signs = await laidOut(() =>
      [...document.querySelectorAll(".oh-folderfold-row")].map((row) => {
        const sign = row.querySelector(".oh-railentry-sign");
        const name = row.querySelector(".oh-railentry-name")?.textContent;
        const drawn = sign !== null && getComputedStyle(sign).visibility !== "hidden" ? "sign" : "none";
        return `${name}: ${row.querySelector(".oh-folderfold-branch") ? "chevron" : drawn}`;
      }),
    );
    expect(signs).toEqual([
      "Archive: sign",
      "Family: sign",
      "Newsletters: sign",
      "Projects: sign",
      "Receipts: sign",
      "test: sign",
      "Travel: chevron",
      "test: sign",
    ]);
  }, 60_000);

  it("past ten at the first level, shows the shelf and one line that shows all of them in place, and then fewer", async () => {
    drawRail(MANY);
    const shut = await laidOut(railLines);
    expect(shut.map((l) => l.name)).toEqual([
      "Folders",
      "Archive",
      "Banking",
      "Books",
      "Car",
      "Family",
      "Health",
      "Home",
      "Show all 17 folders",
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Show all 17 folders" }));
    const open = await laidOut(railLines);
    const names = open.map((l) => l.name);
    // Every folder of the first level once, Travel's own under it shut, and the line to show fewer last.
    expect(names.slice(1, -1)).toEqual([
      "Archive",
      "Banking",
      "Books",
      "Car",
      "Family",
      "Health",
      "Home",
      "Insurance",
      "Music",
      "Newsletters",
      "Photos",
      "Projects",
      "Receipts",
      "test",
      "Travel",
      "Work",
    ]);
    expect(names.at(-1)).toBe("Show fewer folders");
    expect(open.at(-1)!.top).toBeGreaterThanOrEqual(open.at(-2)!.bottom);
  }, 60_000);

  it.each([
    ["at the rail's top", "Archive"],
    ["at the rail's foot", "Travel"],
  ])(
    "opens a folder's menu %s over the whole window, never cut by the rail",
    async (_where, name) => {
      drawRail(FEW);
      fireEvent.contextMenu(screen.getByRole("button", { name }), { clientX: 180, clientY: 120 });
      expect(screen.getByRole("menu")).toBeTruthy();
      const seen = await laidOut(() => {
        const menu = document.querySelector<HTMLElement>('[role="menu"]')!;
        const cutters: string[] = [];
        for (let el = menu.parentElement; el; el = el.parentElement) {
          const s = getComputedStyle(el);
          if (s.maskImage !== "none" || s.clipPath !== "none") cutters.push(el.className);
        }
        return { inRail: menu.closest(".oh-rail") !== null, cutters };
      });
      expect(seen).toEqual({ inRail: false, cutters: [] });
    },
    60_000,
  );
});

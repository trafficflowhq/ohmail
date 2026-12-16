/** @vitest-environment jsdom */
/**
 * AT THE SEATED OHBOX THE OHBOX'S MODEL HAS ONE MOUNT, AND NOTHING OF TODAY'S OHBOX VIEW IS IN THE DOCUMENT. The real
 * shell as a host mounts it: the hosts' own places hand the Ohbox's entry, and the composition above the panes feeds
 * it. Leaving for News and coming back mounts the model once again, and News keeps its reading position. And the rail's number at the seated Ohbox is the old shell's fed one: the count today's
 * rail said. (What every web host was handed through today's adapter left with it: the mail's own supplies say what a
 * browser host hands, in `packages/app/test/mail/supplies.test.tsx`.)
 */
import { fullRailWindow } from "../fixtures/full-rail-window.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { within } from "@testing-library/dom";
import type { EngineMessage } from "@ohmail/wire";
import messages from "../../messages/en.json";
import { act, message, mountShell, stubDom, unmountAll, waitFor } from "../_draft-shell.js";

const seen = vi.hoisted(() => ({ mounts: 0, live: 0 }));

vi.mock("@ohmail/app-logic/ohbox", async (load) => {
  const real = await load<typeof import("@ohmail/app-logic/ohbox")>();
  const { useEffect } = await import("react");
  return {
    ...real,
    useOhboxLive: (...args: Parameters<typeof real.useOhboxLive>) => {
      const model = real.useOhboxLive(...args);
      useEffect(() => {
        seen.mounts += 1;
        seen.live += 1;
        return () => {
          seen.live -= 1;
        };
      }, []);
      return model;
    },
  };
});

async function visit(hash: string): Promise<void> {
  await act(async () => {
    window.location.hash = hash;
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
}
async function rounds(n: number): Promise<void> {
  for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => setTimeout(r, 25)); });
}
/** Today's Ohbox view, by the one name its section had; the seated place draws none. */
const todaysOhbox = (): Element | null => document.querySelector(".view-ohbox");
const rows = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('[role=list] .oh-row[data-listing]')];
const newsFeed = (): HTMLElement | null =>
  within(document.body).queryByRole("region", { name: messages.reads.streamAria })
    ?.querySelector<HTMLElement>(".oh-sheet-scroll") ?? null;
/** The rail's entry for the Ohbox, as the frame draws the fed model. */
const railOhbox = (): HTMLElement | null => document.querySelector<HTMLElement>('nav [data-rail-id="ohbox"] button');

beforeEach(fullRailWindow);
beforeEach(() => {
  try { window.localStorage.clear(); window.sessionStorage.clear(); } catch { /* storage blocked */ }
  stubDom();
  seen.mounts = 0;
  seen.live = 0;
});
afterEach(async () => {
  await unmountAll();
});

describe("the seated Ohbox stands once", () => {
  it("one Ohbox model per visit and a preserved News reading position", async () => {
    await mountShell("#/ohbox", [
      message("m1"), message("m2"), message("news", { folder: "ohmail/Reads" as EngineMessage["folder"], unread: true }),
    ]);
    await waitFor(() => rows().length === 2, "the seated list's two rows");
    expect({ live: seen.live, view: todaysOhbox() !== null }, "at the seated Ohbox").toEqual({ live: 1, view: false });

    await visit("#/reads");
    await waitFor(() => newsFeed()?.querySelector("article") != null, "News's first letter");
    newsFeed()!.scrollTop = 64;
    expect({ live: seen.live, view: todaysOhbox() !== null, rows: rows().filter((row) => ["m1", "m2"].includes(row.dataset.id ?? "")).length }, "at News").toEqual({ live: 0, view: false, rows: 0 });

    await visit("#/ohbox");
    await waitFor(() => rows().length === 2, "the seated list again");
    expect({ live: seen.live, mounts: seen.mounts, view: todaysOhbox() !== null }, "back at the Ohbox").toEqual({
      live: 1, mounts: 2, view: false,
    });
    await visit("#/reads");
    await rounds(4);
    expect(newsFeed()?.scrollTop, "News lost its scroll position").toBe(64);
  }, 60_000);

  it("the rail's number at the seated Ohbox is the fed rail's: the same the old shell says at a view of today's", async () => {
    const unread = { unread: true };
    await mountShell("#/history", [message("m1", unread), message("m2", unread), message("m3")]);
    await waitFor(() => railOhbox()?.getAttribute("aria-label") != null, "the rail's counted Ohbox entry at History");
    const today = railOhbox()!.getAttribute("aria-label");
    expect(today, "today's rail counts the Ohbox's two unread").toMatch(/2/);

    await visit("#/ohbox");
    await waitFor(() => rows().length === 3, "the seated list");
    expect(railOhbox()?.getAttribute("aria-label"), "the rail's Ohbox entry at the seated Ohbox").toBe(today);
  }, 60_000);
});

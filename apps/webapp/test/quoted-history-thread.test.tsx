/** @vitest-environment jsdom */
import { within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { installShellEnv, teardownShellEnv } from "./fixtures/live-walk-shell.js";
import { click, mountThread, msg, openTheRow, patches, settle } from "./fixtures/thread-read-shell.js";
import { stubThreadLayout, type ThreadLayout } from "./fixtures/thread-layout.js";
import { qhFixtures, qhNorm } from "../../../packages/client-engine/test/quoted-history-fixtures.js";

/**
 * THE OWNER'S CASE IN THE SHIPPED SHELL: a conversation whose members each carry their quoted
 * history (an Outlook reply, a Gmail reply, an Exchange plain-text reply). Opened, every panel
 * shows its new words with the history folded behind its toggle; its end marker stands above the
 * toggle, so its top is its header and its own first lines; a folded member reads after the dwell,
 * and pressing a toggle reads or unreads nothing by itself.
 */
const FX = Object.fromEntries(qhFixtures().filter((f) => ["01", "11", "13", "37", "132"].includes(f.id)).map((f) => [f.id, f]));
/** The frame's reading column, where the new shell reads the open conversation. */
const col = (): HTMLElement => document.querySelector<HTMLElement>('[role="region"][aria-label="Open message"]')!;
const panel = (id: string): HTMLElement => col().querySelector<HTMLElement>(`[data-conv-id="${id}"]`)!;
const glances = () => patches.filter((p) => p.via === "glance").map((p) => p.ids);
const follows = (a: Node, b: Node): boolean => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
let layout: ThreadLayout;

beforeAll(async () => {
  await import("./_mail-shell.js");
  await import("@ohmail/ui");
}, 120_000);
beforeEach(() => {
  installShellEnv();
  layout = stubThreadLayout({ heights: { p1: 160, p2: 160, p3: 160, p4: 160 } });
  /* The reader is the subject: the conversation is opened where the new shell mounts it (History is not mounted yet). */
  window.location.hash = "#/ohbox";
});
afterEach(async () => {
  layout.restore();
  await teardownShellEnv();
});

async function openThread(): Promise<void> {
  const host = await mountThread([msg("p1", 0), msg("p2", 10), msg("p3", 20), msg("p4", 30)], {
    bodies: {
      p1: { text: FX["01"]!.text, html: FX["01"]!.html },
      p2: { text: FX["13"]!.text, html: FX["13"]!.html },
      p3: FX["37"]!.text,
      // A new-Mac history holding its own quote and answer.
      p4: { text: FX["132"]!.text, html: FX["132"]!.html },
    },
  });
  await openTheRow(host);
  await settle();
}

describe("a conversation of replies, each carrying its history", () => {
  it("every panel folds its history; its end marker stands above its toggle", async () => {
    await openThread();
    for (const [id, fx] of [["p1", FX["01"]!], ["p2", FX["13"]!], ["p3", FX["37"]!], ["p4", FX["132"]!]] as const) {
      const p = panel(id);
      const toggle = p.querySelector<HTMLButtonElement>("button.oh-history-handle");
      expect(toggle, `${id}: no toggle`).not.toBeNull();
      const start = fx.expect.html?.historyStartText ?? fx.expect.text!.historyStartLineNormalized!;
      expect(qhNorm(p.textContent ?? ""), `${id}: the history is on screen`).not.toContain(qhNorm(start));
      const first = fx.expect.html?.visibleFirstText ?? fx.expect.text!.visibleFirstLine!;
      expect(qhNorm(p.textContent ?? "")).toContain(qhNorm(first));
      const ends = p.querySelectorAll("[data-own-end]");
      expect(ends, `${id}: one end marker`).toHaveLength(1);
      expect(follows(ends[0]!, toggle!), `${id}: the end stands above the toggle`).toBe(true);
    }
  }, 60_000);

  it("a forward folds its duplicate conversation member and opens the earlier hop separately", async () => {
    // p1 is the letter p2 forwards: Outlook's WG: carries no forward wording in its body, only its subject says so.
    const letter = FX["11"]!.text.split("\n").slice(14, 23).join("\n");
    const host = await mountThread([msg("p1", 0, { subject: "AW: Wartung Lüftungsanlage 2. OG" }), msg("p2", 10, { subject: FX["11"]!.subject })], {
      bodies: { p1: letter, p2: { text: FX["11"]!.text, html: FX["11"]!.html } },
    });
    await openTheRow(host);
    await settle();
    const member = panel("p2");
    const copy = () => qhNorm(member.textContent ?? "");
    const show = () => within(member).getByRole("button", { name: "Show quoted text" });
    expect(qhNorm(panel("p1").textContent ?? "")).toContain("vielen Dank für das Angebot.");
    expect(copy()).toContain("bitte die Bestellung vorbereiten");
    expect(copy()).not.toContain("vielen Dank für das Angebot.");
    expect(copy()).not.toContain("anbei wie besprochen unser Angebot");
    await click(show(), "open the forwarded letter");
    expect(copy()).toContain("vielen Dank für das Angebot.");
    expect(copy()).not.toContain("anbei wie besprochen unser Angebot");
    await click(show(), "open the earlier reply");
    expect(copy()).toContain("anbei wie besprochen unser Angebot");
  }, 60_000);

  it("a folded member reads after its dwell; a toggle press reads nothing by itself", async () => {
    await openThread();
    await layout.handScroll(layout.topOf("p2") - 10);
    await settle();
    const before = glances().length;
    await click(panel("p2").querySelector("button.oh-history-handle"), "p2's toggle");
    expect(glances().length, "the press wrote nothing").toBe(before);
    expect(qhNorm(panel("p2").textContent ?? "")).toContain(qhNorm(FX["13"]!.expect.html!.historyStartText!));
    await layout.passDwell();
    await settle();
    expect(glances().flat()).toContain("p2");
  }, 60_000);
});

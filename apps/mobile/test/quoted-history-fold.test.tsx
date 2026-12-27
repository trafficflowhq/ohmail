/** @vitest-environment jsdom */
/**
 * THE PHONE FOLDS EVERY BODY'S QUOTED HISTORY (owner, 2026-10-23: "this should work reliably through
 * all types of history attachments"). A conversation member and the opened message draw their text
 * under `HistoryFold`: the new words, the end marker the read rule takes (before the row), one row,
 * and the history only once it is pressed open. The html half cuts the document before the frame
 * gets it (`sanitizeMailHtmlPhone`'s `fold`): nothing of the history is drawn, fetched or linked.
 */
import { createElement as h, act } from "react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mount, rnDom } from "./_rendered-dom";
import { qhFixtures, qhFolds, qhNorm, qhTypedAnswers } from "../../../packages/client-engine/test/quoted-history-fixtures";

vi.mock("react-native", async () => ({
  ...(await import("./_rendered-dom")).rnDom,
  Linking: { openURL: openedLink.open },
}));
/** The html detector made to throw, as a hostile part might make it. */
const detector = vi.hoisted(() => ({ throws: false }));
vi.mock("@ohmail/client-engine/letter-layout", async (importOriginal) => {
  const real = await importOriginal<typeof import("@ohmail/client-engine/letter-layout")>();
  return {
    ...real,
    quotedHistoryVerdictOfHtml: (...args: Parameters<typeof real.quotedHistoryVerdictOfHtml>) => {
      if (detector.throws) throw new RangeError("Maximum call stack size exceeded");
      return real.quotedHistoryVerdictOfHtml(...args);
    },
  };
});
vi.mock("../src/ui/base", async () => {
  const { rnDom } = await import("./_rendered-dom");
  return { Txt: rnDom.Text, Tap: rnDom.Pressable };
});
vi.mock("../src/theme", () => ({
  useTheme: () => ({ c: new Proxy({}, { get: () => "#000" }), radius: { pill: 999 }, type: new Proxy({}, { get: () => ({}) }) }),
}));
const openedLink = vi.hoisted(() => ({ compose: vi.fn(), open: vi.fn(async () => undefined) }));
vi.mock("expo-router", () => ({ router: { push: openedLink.compose } }));
vi.mock("../src/ui/Sheet", () => ({
  Sheet: ({ open, children }: { open: boolean; children: React.ReactNode }) => open ? children : null,
  SheetRow: ({ label, onPress }: { label: string; onPress: () => void }) => h("button", { onClick: onPress }, label),
}));

const { EN } = await import("../src/copy.en");
const { DE } = await import("../src/copy.de");

const FIXTURES = qhFixtures();
const strip = (s: string): string => qhNorm(s.replace(/^[\s>]+/gm, ""));
let mounted: { el: HTMLElement; unmount(): void } | null = null;
afterEach(() => {
  mounted?.unmount();
  mounted = null;
  openedLink.compose.mockClear();
  openedLink.open.mockClear();
});

const row = (el: HTMLElement): HTMLElement | null => el.querySelector<HTMLElement>('[data-role="button"]');
const shown = (el: HTMLElement): string => strip(el.textContent ?? "");
const press = (b: HTMLElement): void => { act(() => { b.click(); }); };








describe("the row is a button a screen reader can read and operate", () => {

  it("the copy is the web body's own, in both languages", () => {
    const web = (l: string) => (JSON.parse(readFileSync(join(__dirname, `../../webapp/messages/${l}.json`), "utf8")) as {
      bodyText: { show: string; hide: string };
    }).bodyText;
    expect([EN.bodyHistoryShow, EN.bodyHistoryHide]).toEqual([web("en").show, web("en").hide]);
    expect([DE.bodyHistoryShow, DE.bodyHistoryHide]).toEqual([web("de").show, web("de").hide]);
  });

});


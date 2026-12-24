import type { Page } from "@playwright/test";

/**
 * THE PAGE HAS COME TO REST: what `selector` names is drawn, the fonts are in, every animation with an
 * end has ended, and nothing in the document has changed or scrolled for `quietMs`. For a test that measures a page
 * nobody touches, in place of a fixed wait long enough for the slowest machine. A page that never rests
 * is measured after `atMostMs`, as it stands.
 */
export async function pageAtRest(page: Page, selector = "body", quietMs = 120, atMostMs = 5_000): Promise<void> {
  await page.locator(selector).first().waitFor({ state: "attached", timeout: atMostMs }).catch(() => undefined);
  await page.evaluate(async ([quiet, most]) => {
    const until = performance.now() + most!;
    let changed = performance.now();
    const note = (): void => { changed = performance.now(); };
    const seen = new MutationObserver(note);
    document.addEventListener("scroll", note, { capture: true, passive: true });
    seen.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
    const moving = (): boolean => document.getAnimations().some((a) =>
      a.playState === "running" && Number.isFinite(a.effect?.getComputedTiming().endTime ?? Infinity));
    await document.fonts.ready;
    while (performance.now() < until && (moving() || document.fonts.status === "loading" || performance.now() - changed < quiet!))
      await new Promise((r) => requestAnimationFrame(r));
    seen.disconnect();
    document.removeEventListener("scroll", note, { capture: true });
  }, [quietMs, atMostMs]);
}

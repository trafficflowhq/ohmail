/**
 * A warning stands whole. On a computer's two lines its short form stands, and a word or two of the subject after it:
 * where the place's word has no room beside them it leaves the row, and its arrow, which offers every place, stays.
 * Under a finger the warning has a line of its own for the whole sentence, and takes the short form where that does
 * not fit. Measured, because a brand, a place and a person's own text size are as long as they are.
 */
export function warningRoom(warning: HTMLElement | null) {
  const slot = warning?.closest<HTMLElement>(".oh-row-slot");
  const line = warning?.parentElement;
  const sentence = warning?.querySelector<HTMLElement>(".oh-row-warning-words");
  const place = line?.querySelector<HTMLElement>(":scope > .oh-row-place");
  if (!warning || !slot || !line || !sentence || !place || typeof ResizeObserver !== "function") return;
  /* The place's width with its word and the sentence's own, kept from the last time each stood. */
  let whole = 0;
  let said = 0;
  const observer = new ResizeObserver(() => {
    const style = getComputedStyle(line);
    const gap = parseFloat(style.columnGap) || 0;
    if (!slot.hasAttribute("data-place-yields")) whole = place.offsetWidth;
    const stands = sentence.offsetWidth > 0;
    if (stands) said = sentence.scrollWidth;
    const sign = (warning.firstElementChild?.scrollWidth ?? 0) + gap;
    const short = warning.querySelector<HTMLElement>("[data-short]")?.scrollWidth || said;
    const needed = sign + short + 2 * gap + 4 * parseFloat(style.fontSize);
    slot.toggleAttribute("data-place-yields", needed + whole > line.clientWidth);
    const fits = stands ? said <= sentence.clientWidth : sign + said + 2 * gap < line.clientWidth;
    slot.toggleAttribute("data-warning-short", !fits);
  });
  for (const part of [line, place, warning]) observer.observe(part);
  return () => {
    observer.disconnect();
    slot.removeAttribute("data-place-yields");
    slot.removeAttribute("data-warning-short");
  };
}

/** @vitest-environment jsdom */
/** A Resurface row on a phone: the day and the hour stand whole beside a long sender, and Done answers beside its own drawing. */
import { renderToStaticMarkup } from "react-dom/server";
import { Row } from "@ohmail/ui/mail";
import { expect, it } from "vitest";
import { chromium, pageOf } from "../support/browser-page.js";

const row = (id: string) => (
  <Row
    key={id}
    who="Nora Lindt"
    address="nora.lindt.studio.kiln@potters-collective.example"
    people={[]}
    subject={`Kiln service ${id}`}
    when="Heute 09:00"
    own={{ label: "Erledigt", icon: "check", onPress() {} }}
  />
);

it("keeps the time whole and gives Done room for a finger inside its own row", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
    for (const face of ["paper", "mono"]) {
      await page.setContent(
        pageOf({
          root: `data-device="phone" data-touch="1" data-face="${face}"`,
          html: `<div>${renderToStaticMarkup(
            <>
              {row("one")}
              {row("two")}
            </>,
          )}</div>`,
        }),
      );
      const seen = await page.evaluate(() => {
        const slot = document.querySelectorAll<HTMLElement>(".oh-row-slot")[1]!;
        const done = slot.querySelector<HTMLElement>("button[data-own]")!;
        const when = slot.querySelector<HTMLElement>(".oh-row-when")!;
        const address = slot.querySelector<HTMLElement>(".oh-row-address-words")!;
        const at = done.getBoundingClientRect();
        const middle = at.top + at.height / 2;
        const hits = (x: number, y: number) =>
          document.elementFromPoint(x, y)?.closest("button[data-own]") === done;
        let top = middle;
        while (hits(at.left + at.width / 2, top - 1)) top -= 1;
        let foot = middle;
        while (hits(at.left + at.width / 2, foot + 1)) foot += 1;
        return {
          tall: foot - top,
          left: hits(at.left - 5, middle),
          right: hits(at.right + 5, middle),
          inRow: top >= slot.getBoundingClientRect().top && foot <= slot.getBoundingClientRect().bottom,
          lines: when.getClientRects().length,
          time: when.scrollWidth <= when.clientWidth && when.offsetHeight < 26,
          cut: address.scrollWidth > address.clientWidth,
        };
      });
      expect(seen.tall, face).toBeGreaterThanOrEqual(42);
      expect({ ...seen, tall: 0 }, face).toEqual({
        tall: 0,
        left: true,
        right: true,
        inRow: true,
        lines: 1,
        time: true,
        cut: true,
      });
    }
  } finally {
    await browser.close();
  }
});

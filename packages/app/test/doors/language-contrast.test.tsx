import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { chromium } from "@playwright/test";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { LanguageSwitch } from "../../src/text/language-switch.js";

it.each(["way-language", "fr-language-switch"])(
  "keeps the other language readable in %s before hover or focus",
  async (wrapper) => {
    const css = execFileSync(
      process.execPath,
      [join(__dirname, "doors-sheets.mjs"), ...(wrapper === "fr-language-switch" ? ["--with-frame"] : [])],
      {
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
      },
    );
    const markup = renderToStaticMarkup(
      <div className="oh-page">
        <div className={wrapper}>
          <LanguageSwitch language={{ locale: "en", setLocale: vi.fn(), adoptLocale: vi.fn() }} />
        </div>
      </div>,
    );
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      for (const face of ["paper", "mono"]) {
        for (const scheme of ["light", "dark"]) {
          await page.setContent(
            `<!doctype html><html data-scheme="${scheme}" data-face="${face}"><style>${css}</style><body>${markup}</body></html>`,
          );
          const { ratio, ground } = await page
            .getByRole("button", { name: "DE · Deutsch", exact: true })
            .evaluate((button) => {
              const context = document.createElement("canvas").getContext("2d")!;
              const luminance = () => {
                const channels = Array.from(context.getImageData(0, 0, 1, 1).data).map((byte) => {
                  const value = byte / 255;
                  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
                });
                return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
              };
              context.fillStyle = getComputedStyle(button.closest(".oh-page")!).backgroundColor;
              context.fillRect(0, 0, 1, 1);
              const ground = luminance();
              context.globalAlpha = Number(
                getComputedStyle(button.closest(".way-language, .fr-language-switch")!).opacity,
              );
              context.fillStyle = getComputedStyle(button).color;
              context.fillRect(0, 0, 1, 1);
              const text = luminance();
              return { ratio: (Math.max(text, ground) + 0.05) / (Math.min(text, ground) + 0.05), ground };
            });
          expect(ground < 0.5, face + " " + scheme).toBe(scheme === "dark");
          expect(ratio, face + " " + scheme).toBeGreaterThanOrEqual(4.5);
        }
      }
    } finally {
      await browser.close();
    }
  },
  30000,
);

it("keeps both sign-in languages independently tappable on a phone", async () => {
  const css = execFileSync(process.execPath, [join(__dirname, "doors-sheets.mjs")], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
    for (const locale of ["en", "de"] as const) {
      const html = renderToStaticMarkup(
        <div className="oh-root way-stage">
          <div className="oh-page">
            <div className="oh-page-top">
              <div className="oh-page-corner">
                <div className="way-language">
                  <LanguageSwitch language={{ locale, setLocale: vi.fn(), adoptLocale: vi.fn() }} />
                </div>
              </div>
            </div>
          </div>
        </div>,
      );
      await page.setContent(
        `<!doctype html><html data-device="phone" data-touch="1" lang="${locale}"><style>${css}</style><body>${html}</body></html>`,
      );
      const hits = await page.getByRole("button").evaluateAll((buttons) =>
        buttons.map((button) => {
          const r = button.getBoundingClientRect();
          return Array.from({ length: 40 }, (_, i) =>
            button.contains(document.elementFromPoint(r.x + r.width / 2 + i - 19.5, r.y + r.height / 2)),
          ).filter(Boolean).length;
        }),
      );
      expect(hits).toEqual([40, 40]);
    }
  } finally {
    await browser.close();
  }
});

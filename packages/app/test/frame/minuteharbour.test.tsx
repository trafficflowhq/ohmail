/** @vitest-environment jsdom */
/**
 * The sync activity strip must still render on an older WebView whose Intl has no style-unit formatter: the title and
 * the hidden description carry the elapsed time, and the check mark needs no formatter at all.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SyncStatus } from "../../src/frame/SyncStatus.js";
import { TextProvider } from "../../src/text/index.js";
import frameEn from "../../messages/frame.en.json" with { type: "json" };
import frameDe from "../../messages/frame.de.json" with { type: "json" };

function markup(locale: "en" | "de", age: number | null): string {
  const messages = locale === "en" ? frameEn : frameDe;
  return renderToStaticMarkup(
    <TextProvider locale={locale} messages={messages} timeZone="UTC">
      <SyncStatus row={{ age, live: false }} waiting={false} confirmed={false} />
    </TextProvider>,
  );
}

/** Simulates the older WebView: constructing a style-unit number formatter throws RangeError, everything else works. */
function onOlderWebView(run: () => void): void {
  const real = Intl.NumberFormat;
  const standIn = new Proxy(real, {
    construct(target, args) {
      const options = args[1] as { style?: string } | undefined;
      if (options?.style === "unit") throw new RangeError("older webviews have no unit formatter");
      return Reflect.construct(target, args);
    },
  });
  (Intl as { NumberFormat: typeof Intl.NumberFormat }).NumberFormat = standIn;
  try {
    run();
  } finally {
    (Intl as { NumberFormat: typeof Intl.NumberFormat }).NumberFormat = real;
  }
}

describe("the sync strip on a WebView without the unit formatter", () => {
  it("keeps the titled and hidden elapsed time at one minute, in both languages", () => {
    onOlderWebView(() => {
      expect(markup("en", 60_000)).toContain("Checked 1 min ago");
      expect(markup("de", 60_000)).toContain("Vor 1 Min. geprüft");
    });
  });

  it("draws the check mark with its title at age zero, in both languages", () => {
    onOlderWebView(() => {
      const en = markup("en", 0);
      expect(en).toContain("Checked just now");
      expect(en).toContain("oh-sync-tick");
      const de = markup("de", 0);
      expect(de).toContain("Gerade geprüft");
      expect(de).toContain("oh-sync-tick");
    });
  });

  it("with the native formatter the elapsed span still shows the unit output", () => {
    for (const locale of ["en", "de"] as const) {
      const html = markup(locale, 60_000);
      const expected = new Intl.NumberFormat(locale, { style: "unit", unit: "minute" }).format(1);
      expect(html).toContain("sync-elapsed");
      expect(html).toContain(expected);
    }
  });
});

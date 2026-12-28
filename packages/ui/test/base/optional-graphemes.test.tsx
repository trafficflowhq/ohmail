/** @vitest-environment jsdom */
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

it("loads mail headings and calendar titles where the browser has no segmenter", async () => {
  const realIntl = Intl;
  vi.stubGlobal("Intl", Object.create(Intl, { Segmenter: { value: undefined } }));
  const endDotImport = import("../../src/base/Primitives/EndDot.js");
  const titleImport = import("../../src/calendar/use-event-title.js");
  const outcomes = await Promise.allSettled([endDotImport, titleImport]);
  try {
    expect.soft(outcomes[0]?.status).toBe("fulfilled");
    expect.soft(outcomes[1]?.status).toBe("fulfilled");
    const [{ EndDot }, { useEventTitle }] = await Promise.all([endDotImport, titleImport]);
    expect(typeof useEventTitle).toBe("function");
    const markup = renderToStaticMarkup(
      <EndDot kind="ink" wrapLastWord>
        {"New mail."}
      </EndDot>,
    );
    expect(markup).toContain('<span class="oh-nowrap">mail');
  } finally {
    vi.unstubAllGlobals();
  }
  expect(Intl).toBe(realIntl);
  const { EndDot } = await endDotImport;
  const markup = renderToStaticMarkup(
    <EndDot kind="ink" wrapLastWord>
      {"Cafe\u0301."}
    </EndDot>,
  );
  expect(markup).toContain(`<span class="oh-nowrap">e\u0301`);
});

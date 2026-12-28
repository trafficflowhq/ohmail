// @vitest-environment jsdom
import { render } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { setBodyWords } from "@ohmail/letter-body/words";
import { LetterBody } from "../../src/reader/body/LetterBody.js";
import type { LetterProps } from "../../src/reader/ports.js";
import { TextProvider } from "../../src/text/index.js";

const engineStub = vi.hoisted(
  () => ({}) as NonNullable<ReturnType<typeof import("@ohmail/app-logic/engine").useEngineOrNull>>,
);
vi.mock("@ohmail/app-logic/engine", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ohmail/app-logic/engine")>();
  return { ...actual, useEngineOrNull: () => engineStub };
});

it("a closed letter's image notice says the German caption once the catalogue lands", () => {
  const onNotice = vi.fn();
  const props: LetterProps = {
    noticeOnly: true,
    messageId: "m",
    text: "",
    html: '<img width="400" height="300" src="https://example.invalid/photo.jpg">',
    subject: "",
    scheme: "light",
    owner: null,
    remoteLoaded: false,
    imageProxy: null,
    loadTrackingPixels: false,
    onNotice,
    onControls: vi.fn(),
  };
  const view = render(
    <TextProvider locale="de" messages={{}} timeZone="UTC" pending>
      <LetterBody {...props} />
    </TextProvider>,
  );
  try {
    const first = onNotice.mock.lastCall?.[0];
    expect(first?.caption).toBe("Images blocked");
    view.rerender(
      <TextProvider
        locale="de"
        timeZone="UTC"
        messages={{
          mailBody: { imagesCaption: "Bilder blockiert", blockedOne: "1 externes Bild blockiert." },
        }}
      >
        <LetterBody {...props} />
      </TextProvider>,
    );
    const last = onNotice.mock.lastCall?.[0];
    expect(last?.caption).toBe("Bilder blockiert");
    expect(last?.text).toContain("1 externes Bild blockiert.");
  } finally {
    view.unmount();
    setBodyWords(null);
  }
});

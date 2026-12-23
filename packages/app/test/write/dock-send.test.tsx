/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, expect, it } from "vitest";
import { TextProvider, type Messages } from "../../src/text/index.js";
import { WriteAbove } from "../../src/write/above.js";
import { DockSend } from "../../src/write/dock/DockSend.js";
import { FRAME_WORDS } from "../support/frame-words.js";
import write from "../../messages/write.en.json" with { type: "json" };

afterEach(cleanup);

it("puts Send first in a phone's reply, before Discard or More, as in a new letter", () => {
  const buttons = (done: (() => void) | null) => {
    const writing = { sendReplyAndDone: () => done } as unknown as ComponentProps<
      typeof WriteAbove
    >["writing"];
    const reply = { messageId: "m1", send: { phase: "idle" } } as unknown as ComponentProps<
      typeof DockSend
    >["reply"];
    const gate = { mayGo: true, tooLong: false, empty: { empty: false } } as unknown as ComponentProps<
      typeof DockSend
    >["gate"];
    render(
      <TextProvider locale="en" messages={{ ...FRAME_WORDS.en, ...(write as Messages) }} timeZone="UTC">
        <WriteAbove writing={writing} beside={{} as ComponentProps<typeof WriteAbove>["beside"]}>
          <DockSend reply={reply} gate={gate} onSend={() => undefined} />
        </WriteAbove>
      </TextProvider>,
    );
    const names = screen
      .getAllByRole("button")
      .map((b) => b.getAttribute("aria-label") ?? b.textContent?.trim());
    cleanup();
    return names;
  };
  expect(buttons(null)).toEqual(["Send", "Discard"]);
  expect(buttons(() => undefined)).toEqual(["Send", "More"]);
});

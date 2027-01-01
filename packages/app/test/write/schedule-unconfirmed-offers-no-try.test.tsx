/** @vitest-environment jsdom */
/** A Send Later nobody could confirm may have gone: no press beside its sentence sends the letter again. */
import type { ComponentProps } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { sendLine } from "@ohmail/app-logic/writing/send-line";
import { phaseFor } from "@ohmail/app-logic/writing/mail-send";
import { TextProvider, type Messages } from "../../src/text/index.js";
import { WriteAbove } from "../../src/write/above.js";
import { Status } from "../../src/write/status/Status.js";
import { FRAME_WORDS } from "../support/frame-words.js";
import de from "../../messages/write.de.json" with { type: "json" };
import en from "../../messages/write.en.json" with { type: "json" };

afterEach(cleanup);

type Above = ComponentProps<typeof WriteAbove>;

/** The reply's line, and its short mark beside the sender (`compact`), over a refusal with this code. */
function line(locale: "en" | "de", code: string, compact: boolean) {
  const send = phaseFor({
    id: "a",
    key: "k",
    status: "rolled_back",
    seq: null,
    error: { message: "x", code, status: null },
  } as Parameters<typeof phaseFor>[0]);
  const words = (locale === "de" ? de : en) as Messages;
  const beside = {
    online: () => true,
    sendLine,
    sendLineValues: () => ({ size: "" }),
  } as unknown as Above["beside"];
  return render(
    <TextProvider locale={locale} messages={{ ...FRAME_WORDS[locale], ...words }} timeZone="UTC">
      <WriteAbove writing={{} as Above["writing"]} beside={beside}>
        <Status
          at="one"
          send={send}
          held={null}
          locked={null}
          compact={compact}
          onResolve={() => undefined}
          onRetry={() => undefined}
        />
      </WriteAbove>
    </TextProvider>,
  ).container;
}

it.each([
  ["en", en],
  ["de", de],
] as const)("%s: the sentence stands alone, and the short mark does not say Not sent", (locale, words) => {
  const { status } = words.write;
  expect(line(locale, "schedule_unconfirmed", false).textContent).toBe(status.scheduleUnconfirmed);
  expect(screen.queryByRole("button")).toBeNull();
  expect(line(locale, "schedule_unconfirmed", true).textContent).toBe("");
  cleanup();
  // A letter that certainly did not go keeps both.
  line(locale, "send_unreachable", false);
  expect(screen.getByRole("button", { name: status.tryAgain })).toBeTruthy();
  expect(line(locale, "send_unreachable", true).textContent).toBe(status.shortFailed);
});

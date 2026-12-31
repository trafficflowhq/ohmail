/** @vitest-environment jsdom */
/** The foot's own figure is grouped the way the reader's language groups it, as the sentence beside it is. */
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SelectionActions } from "../../src/place-list/SelectionFoot.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import de from "../../messages/ohbox.de.json";
import en from "../../messages/ohbox.en.json";

vi.mock("../../src/frame/commands.js", () => ({ useSelectionBar: () => undefined }));

afterEach(cleanup);

function figure(locale: "de" | "en", count: number): string | null {
  const view = render(
    <TextProvider locale={locale} messages={(locale === "de" ? de : en) as Messages} timeZone="UTC">
      <SelectionActions selection={{ count, clear: () => undefined }} verbs={[]} />
    </TextProvider>,
  );
  return view.container.querySelector("b.oh-actionpanel-count")?.textContent ?? null;
}

it("groups the figure as the reader's language groups it", () => {
  // The bar and the sentence beside it read the same number the same way.
  expect(figure("de", 1042)).toBe("1.042");
  expect(figure("en", 1042)).toBe("1,042");
});

it("prints a figure too small to group as it stands", () => {
  expect(figure("de", 12)).toBe("12");
  expect(figure("en", 12)).toBe("12");
});

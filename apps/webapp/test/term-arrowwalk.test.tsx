/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import * as React from "react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import en from "../messages/en.json";
import { SubjectRuleSheet } from "../app/screening/SubjectRuleSheet";
import type { SubjectRuleContext } from "@ohmail/app-logic/press/subject-rule";

/**
 * The subject-term radios walk with the arrow keys: Right/Down forward, Left/Up back, wrapping at
 * the ends, and the radio they land on becomes the choice. The textbox beside them keeps its own
 * keys — its arrows move the caret, not the choice.
 */
const h = React.createElement;

afterEach(cleanup);

async function open() {
  const onConfirm = vi.fn();
  const onClose = vi.fn();
  const ctx: SubjectRuleContext = {
    messageId: "a",
    subject: "[Alert] Disk",
    address: ["desk", "sample.invalid"].join("@"),
    name: null,
    current: null,
    token: "Alert",
    bodyToken: "Notice",
    messages: [],
    existing: [],
  };
  render(h(NextIntlClientProvider, {
    locale: "en",
    timeZone: "UTC",
    messages: en,
    children: h(SubjectRuleSheet, { state: { messageId: "a", x: 0, y: 0 }, ctx, onConfirm, onClose }),
  }));
  await act(async () => {});
  return { onConfirm };
}

describe("the subject-term radio group walks with the arrow keys", () => {
  it("Right and Left move focus and choice through the radios, wrapping at the ends", async () => {
    const { onConfirm } = await open();
    const group = screen.getByRole("radiogroup", { name: en.screening.subjectTermAria });
    const radios = within(group).getAllByRole("radio");
    expect(radios.map((r) => r.getAttribute("tabindex"))).toEqual(["0", "-1", "-1"]);
    await act(async () => { radios[0]!.focus(); });
    await act(async () => { fireEvent.keyDown(radios[0]!, { key: "ArrowRight" }); });
    expect(document.activeElement).toBe(radios[1]);
    expect(radios[1]!.getAttribute("aria-checked")).toBe("true");
    expect(radios.map((r) => r.getAttribute("tabindex"))).toEqual(["-1", "0", "-1"]);
    expect(onConfirm).not.toHaveBeenCalled();
    await act(async () => { fireEvent.keyDown(radios[1]!, { key: "ArrowUp" }); });
    expect(document.activeElement).toBe(radios[0]);
    expect(radios[0]!.getAttribute("aria-checked")).toBe("true");
    expect(radios.map((r) => r.getAttribute("tabindex"))).toEqual(["0", "-1", "-1"]);
    await act(async () => { fireEvent.keyDown(radios[0]!, { key: "ArrowLeft" }); });
    expect(document.activeElement).toBe(radios[2]);
    expect(radios[2]!.getAttribute("aria-checked")).toBe("true");
    expect(radios.map((r) => r.getAttribute("tabindex"))).toEqual(["-1", "-1", "0"]);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("leaves the arrows in the subject textbox to the textbox", async () => {
    await open();
    const group = screen.getByRole("radiogroup", { name: en.screening.subjectTermAria });
    const input = within(group).getByRole("textbox");
    const whole = within(group).getAllByRole("radio")[1]!;
    await act(async () => { input.focus(); });
    expect(whole.getAttribute("aria-checked")).toBe("true");
    await act(async () => { expect(fireEvent.keyDown(input, { key: "ArrowRight" })).toBe(true); });
    expect(document.activeElement).toBe(input);
    expect(whole.getAttribute("aria-checked")).toBe("true");
  });
});
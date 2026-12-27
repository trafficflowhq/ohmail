/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import * as React from "react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import en from "../messages/en.json";
import { SubjectRuleSheet } from "../app/screening/SubjectRuleSheet";
import type { SubjectRuleContext } from "@ohmail/app-logic/press/subject-rule";
import { closeTopOverlay } from "@ohmail/ui/base";

/**
 * The sheet's keyboard Escape and the system Back both return to the sender card (onBack),
 * not out of the sheet (onClose). With no onBack, the same paths fall back to closing.
 */
const h = React.createElement;

afterEach(cleanup);

function mount(withBack: boolean) {
  const onConfirm = vi.fn();
  const onClose = vi.fn();
  const onBack = vi.fn();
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
    children: h(SubjectRuleSheet, {
      state: { messageId: "a", x: 0, y: 0 },
      ctx,
      onConfirm,
      onClose,
      ...(withBack ? { onBack } : {}),
    }),
  }));
  return { onConfirm, onClose, onBack: withBack ? onBack : onClose };
}

describe("Escape and system back step to the sender card", () => {
  it("Escape on the dialog goes to onBack, never to close or confirm", async () => {
    const { onBack, onClose, onConfirm } = mount(true);
    const dialog = screen.getByRole("dialog");
    await act(async () => {
      fireEvent.keyDown(dialog, { key: "Escape", bubbles: true, cancelable: true });
    });
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("the system back closes the top layer and lands on onBack", async () => {
    const { onBack, onClose, onConfirm } = mount(true);
    let result = false;
    await act(async () => {
      result = closeTopOverlay();
    });
    expect(result).toBe(true);
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("with no onBack, the system back still closes once", async () => {
    const { onClose, onConfirm } = mount(false);
    let result = false;
    await act(async () => {
      result = closeTopOverlay();
    });
    expect(result).toBe(true);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
  });
});
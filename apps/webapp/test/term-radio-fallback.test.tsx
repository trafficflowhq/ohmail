/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import * as React from "react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import en from "../messages/en.json";
import { SubjectRuleSheet } from "../app/screening/SubjectRuleSheet";
import type { SubjectRuleContext } from "@ohmail/app-logic/press/subject-rule";

/**
 * The detected suggestion can disappear while the sheet is open (the detection refreshed).
 * The group must then fall back to the always-rendered whole-subject radio as its one tabbable
 * radio, and nothing stays checked — the tab stop never leaves the group.
 */
const h = React.createElement;

afterEach(cleanup);

function baseCtx(token: string | null, bodyToken: string | null): SubjectRuleContext {
  return {
    messageId: "a",
    subject: "[Alert] Disk",
    address: ["desk", "sample.invalid"].join("@"),
    name: null,
    current: null,
    token,
    bodyToken,
    messages: [],
    existing: [],
  };
}

function openSheet(ctx: SubjectRuleContext) {
  const onConfirm = vi.fn();
  const onClose = vi.fn();
  const view = (c: SubjectRuleContext) =>
    h(NextIntlClientProvider, {
      locale: "en",
      timeZone: "UTC",
      messages: en,
      children: h(SubjectRuleSheet, {
        state: { messageId: "a", x: 0, y: 0 },
        ctx: c,
        onConfirm,
        onClose,
      }),
    });
  const { rerender } = render(view(ctx));
  return {
    rerender: async (c: SubjectRuleContext) => { await act(async () => { rerender(view(c)); }); },
    onConfirm,
  };
}

/** The radios of the term group, in DOM order, scoped by the whole-subject radio's class. */
function radios(): HTMLElement[] {
  const group = document.querySelector(".sm-edit-pick")!.closest('[role="radiogroup"]')!;
  return Array.from(group.querySelectorAll<HTMLElement>('[role="radio"]'));
}

describe("the term radio group keeps its tab stop when a suggestion disappears", () => {
  it("falls back to the whole-subject radio when the token suggestion disappears", async () => {
    const { rerender, onConfirm } = openSheet(baseCtx("Alert", "Notice"));
    expect(radios().map((r) => r.getAttribute("tabindex"))).toEqual(["0", "-1", "-1"]);
    await rerender(baseCtx(null, "Notice"));
    expect(radios().map((r) => r.getAttribute("tabindex"))).toEqual(["0", "-1"]);
    expect(radios().some((r) => r.getAttribute("aria-checked") === "true")).toBe(false);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("falls back to the whole-subject radio when the chosen content suggestion disappears", async () => {
    const { rerender, onConfirm } = openSheet(baseCtx("Alert", "Notice"));
    fireEvent.click(radios()[2]!);
    expect(radios().map((r) => r.getAttribute("tabindex"))).toEqual(["-1", "-1", "0"]);
    await rerender(baseCtx("Alert", null));
    expect(radios().map((r) => r.getAttribute("tabindex"))).toEqual(["-1", "0"]);
    expect(radios().some((r) => r.getAttribute("aria-checked") === "true")).toBe(false);
    expect(onConfirm).not.toHaveBeenCalled();
  });
});
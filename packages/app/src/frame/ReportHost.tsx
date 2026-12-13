/** Reports at the foot, each drawn as its own announcement. */
import { useLayoutEffect } from "react";
import { Report } from "@ohmail/ui/base";
import type { ReportSlotApi, SlotReport } from "./report-slot.js";

/**
 * Give the compact frame the report stack's height in CSS pixels while a report there acts, and none otherwise. The
 * value is written only when it changes: a report drawn anew at the same height restyles nothing below the frame.
 */
export function measureReport(node: HTMLDivElement | null) {
  const frame = node?.parentElement;
  if (!node || !frame) return;
  let room: string | null = null;
  let previous: Element | null = null;
  const measure = () => {
    // Place the whole stack once per action, before a pointer can reach Undo.
    const current = node.lastElementChild;
    if (current !== previous) {
      previous = current;
      node.style.removeProperty("margin-bottom");
      const row = current && frame.querySelector('.oh-row[data-cursor], .oh-row[aria-selected="true"]');
      if (row) {
        const item = row.getBoundingClientRect();
        const box = node.getBoundingClientRect();
        const lift = box.bottom - item.top + 8;
        if (
          box.right > item.left &&
          box.left < item.right &&
          box.top < item.bottom &&
          box.bottom > item.top &&
          lift < box.top
        ) {
          node.style.marginBottom = lift + "px";
        }
      }
    }
    if (frame.dataset.rail && frame.dataset.rail !== "dock") return;
    const now = node.querySelector("[data-report-action]") ? `${node.offsetHeight}px` : null;
    if (now === room) return;
    room = now;
    if (now === null) frame.style.removeProperty("--fr-report-height");
    else frame.style.setProperty("--fr-report-height", now);
  };
  measure();
  const resized = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
  resized?.observe(node);
  const drawn = typeof MutationObserver === "undefined" ? null : new MutationObserver(measure);
  drawn?.observe(node, { childList: true, subtree: true, attributeFilter: ["data-report-action"] });
  return () => {
    resized?.disconnect();
    drawn?.disconnect();
    frame.style.removeProperty("--fr-report-height");
  };
}

export function ReportHost({
  slot,
  hideKeyedUndo = false,
}: {
  slot: Pick<ReportSlotApi, "state" | "gone" | "presented">;
  hideKeyedUndo?: boolean;
}) {
  const { standing, notices } = slot.state;
  const hidden = hideKeyedUndo && standing?.kind === "undo" && Boolean(standing.press?.keyHint);
  const calendarId = standing?.calendarScope === undefined ? undefined : standing.id;
  const expiredId = hidden && standing.leaving ? standing.id : undefined;
  const { gone, presented } = slot;
  useLayoutEffect(() => {
    if (calendarId !== undefined) presented(calendarId);
  }, [calendarId, presented]);
  useLayoutEffect(() => {
    if (expiredId !== undefined) gone(expiredId);
  }, [expiredId, gone]);

  return (
    <>
      {notices.map((notice) => (
        <Dismissible key={notice.id} notice={notice} />
      ))}
      {standing && !hidden ? <Standing key={standing.id} standing={standing} gone={gone} /> : null}
    </>
  );
}

function Dismissible({ notice }: { notice: SlotReport }) {
  const press = notice.press;
  return press ? (
    <Report kind="why" why="" act={{ label: press.label, onPress: press.onPress }}>
      {notice.message}
    </Report>
  ) : null;
}

function Standing({
  standing,
  gone,
}: {
  standing: NonNullable<ReportSlotApi["state"]["standing"]>;
  gone: ReportSlotApi["gone"];
}) {
  if (standing.kind === "why") return <Dismissible notice={standing} />;
  const common = { leaving: standing.leaving, onGone: () => gone(standing.id) };
  const undo =
    standing.kind === "undo" &&
    !standing.dismissed &&
    standing.press &&
    (!standing.leaving || standing.undoDuringFade)
      ? standing.press
      : undefined;
  return (
    <Report
      {...common}
      line={standing.line}
      multiline={standing.multiline}
      undo={undo && standing.leaving ? { ...undo, keyHint: undefined } : undo}
    >
      {standing.message}
    </Report>
  );
}

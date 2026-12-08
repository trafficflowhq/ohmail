import { useContext, useEffect, type RefObject } from "react";
import { FrameContext } from "../frame/commands.js";
import { useWritingViewport } from "./keyboard-viewport.js";
import {
  scrollIntoViewProgrammatically,
  scrollProgrammatically,
} from "@ohmail/app-logic/session/programmatic-scroll";

/**
 * THE REPLY WRITTEN IN PLACE (a stream's card answered where it stands) COMES TO THE PERSON when it opens: the conversation above it can be taller than the column, and the text's
 * focus does not scroll (`scrollIntoView: false`), so a reply opened under a long letter would stand below the fold.
 * Its sheet (the composer's own, handed by its ref) is brought into view by its bottom edge, where its last line and
 * the foot are. While the conversation or editor is still settling, keep that landing until the person takes over.
 */
export function useReplyViewport(sheet: RefObject<HTMLElement | null>): boolean {
  const { writingAboveKeyboard } = useWritingViewport(
    sheet,
    useContext(FrameContext)?.api.plan.pointer === "coarse",
  );
  useEffect(() => {
    const editor = sheet.current;
    if (!editor) return;
    const port = editor.closest<HTMLElement>("[data-reading-scroll]");
    const run = editor.closest(".oh-sheet-run");
    /* Docked at the column's foot it is in view already, and the conversation above it is the dock's to hold. */
    if (!port) return;
    if (!port.closest("[data-writing-keyboard]")) scrollIntoViewProgrammatically(editor, { block: "end" });
    if (!port || !run || typeof ResizeObserver !== "function") return;

    let settling = Boolean(port.closest("[data-read-column]"));
    /* Only what the person writes brings the reply back: a resize while they read the letters above leaves them
       there. The typing's own resize is observed in the frame that draws it; the mark ends with the next one. */
    const win = editor.ownerDocument.defaultView;
    let typed = false;
    const onInput = (): void => {
      typed = true;
      win?.requestAnimationFrame(() => win.requestAnimationFrame(() => (typed = false)));
    };
    editor.addEventListener("input", onInput);
    const watch = new ResizeObserver(() => {
      if (port.closest("[data-writing-keyboard]")) return;
      if (settling) scrollProgrammatically(port, port.scrollHeight - port.clientHeight);
      else if (typed && editor.contains(editor.ownerDocument.activeElement)) {
        // The reply grows upwards while typing. Once capped, only its text scrolls.
        scrollIntoViewProgrammatically(editor.querySelector(".oh-composer-editor") ?? editor, {
          block: "nearest",
        });
      }
    });
    watch.observe(editor);
    if (settling) {
      watch.observe(run);
      watch.observe(port);
    }
    const input = ["wheel", "touchstart", "pointerdown", "keydown"] as const;
    const release = (): void => {
      settling = false;
      watch.unobserve(run);
      watch.unobserve(port);
      for (const event of input) port.removeEventListener(event, release, true);
    };
    for (const event of input) port.addEventListener(event, release, { passive: true, capture: true });
    return () => {
      release();
      watch.disconnect();
      editor.removeEventListener("input", onInput);
    };
  }, [sheet]);
  return writingAboveKeyboard;
}

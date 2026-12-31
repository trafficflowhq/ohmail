/**
 * THE REPLY'S DOCK: its own state while it stands at the foot of its reading column, its controls at the end of the
 * head's first line, and the line it is put aside as where the column is short. The measures are `use-dock.ts`'s.
 */
import { useContext, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { Button } from "@ohmail/ui/base";
import { ComposerLine } from "@ohmail/ui/mail";
import { FrameContext } from "../../frame/commands.js";
import { useText } from "../../text/index.js";
import type { EditorHandle } from "../ports.js";
import { useReplyViewport } from "../reply-landing.js";
import { useDock, useThreadLanding } from "./use-dock.js";

/**
 * THE DOCK'S OWN STATE: whether its column makes it compact (measured), expanded for a long letter, and, compact,
 * put aside as one line by a press in the conversation. On a phone the dock stands on the keyboard.
 */
export function useReplyDock(
  sheet: RefObject<HTMLElement | null>,
  handle: EditorHandle | null,
  docked: boolean,
  bringToLatest: boolean,
  newestFirst: boolean,
) {
  const frame = useContext(FrameContext)?.api;
  const plan = frame?.plan;
  const [expanded, setExpanded] = useState(false);
  const [aside, setAside] = useState(false);
  const none = useRef<HTMLElement | null>(null);
  const landscape = plan?.device === "fold" && plan.pose === "land" && plan.pointer === "coarse";
  const measured = useDock(docked ? sheet : none, plan?.device === "phone", aside, landscape);
  const compact = docked ? measured : false;
  /* Under a finger the marks wait behind "Aa"; a short window puts them there once it is measured. */
  const [marksShown] = useState(() => !docked || plan?.pointer !== "coarse");
  const writingAboveKeyboard = useReplyViewport(sheet);
  useThreadLanding(docked ? sheet : none, bringToLatest, newestFirst);
  const refocus = useRef(false);
  useEffect(() => {
    if (aside || !refocus.current) return;
    refocus.current = false;
    handle?.focus({ preventScroll: true });
  }, [aside, handle]);
  /* Compact: a press in the conversation (on no control) puts the reply aside; its text is kept. */
  useEffect(() => {
    const thread = sheet.current?.closest(".oh-sheet")?.querySelector<HTMLElement>(":scope > .oh-sheet-body");
    if (compact !== true || aside || expanded || !thread) return undefined;
    const put = (event: PointerEvent): void => {
      const at = event.target;
      if (at instanceof Element && at.closest("button, a, input, [role=button], [contenteditable=true]"))
        return;
      setAside(true);
    };
    thread.addEventListener("pointerdown", put);
    return () => thread.removeEventListener("pointerdown", put);
  }, [sheet, compact, aside, expanded]);
  return {
    compact,
    narrow: plan?.device === "phone" && plan.size === "compact",
    writingAboveKeyboard,
    marksShown,
    expanded,
    setExpanded,
    aside: aside && compact === true,
    putAside: () => {
      setExpanded(false);
      setAside(true);
    },
    open: (wide: boolean) => {
      refocus.current = true;
      setExpanded(wide);
      setAside(false);
    },
  };
}

/** The dock's controls at the end of its head's first line: Expand, and compact, the way to put it aside. */
export function DockTools({ dock }: { readonly dock: ReturnType<typeof useReplyDock> }) {
  const t = useText("write");
  return (
    <>
      <Button
        kind="quiet"
        size="s"
        icon="expand"
        label={t(dock.expanded ? "dock.collapse" : "dock.expand")}
        pressed={dock.expanded}
        onPress={() => dock.setExpanded(!dock.expanded)}
      />
      {dock.compact === true ? (
        <Button kind="quiet" size="s" icon="down" label={t("dock.aside")} onPress={dock.putAside} />
      ) : null}
    </>
  );
}

/** The reply put aside: one line at the panel's place, its text kept. A press opens it again. */
export function DockLine({
  dock,
  label,
  person,
  words,
  send,
}: {
  readonly dock: ReturnType<typeof useReplyDock>;
  /** "Reply to Giulia Ferrari": the line's name, and what stands in it while nothing is written. */
  readonly label: string;
  readonly person: { readonly name: string; readonly address: string } | undefined;
  /** The text as it is written; empty: none yet. */
  readonly words: string;
  readonly send: ReactNode;
}) {
  const t = useText("write");
  const first = words.replace(/\s+/g, " ").trim().slice(0, 160);
  return (
    <ComposerLine
      label={label}
      person={person}
      words={first === "" ? undefined : first}
      placeholder={label}
      onOpen={() => dock.open(false)}
      expand={{ label: t("dock.expand"), onPress: () => dock.open(true) }}
      send={send}
    />
  );
}

import type { ComposeAttachment } from "@ohmail/wire";
import { useLayoutEffect, useRef, useState } from "react";

export function useRemovalFocus(list: readonly ComposeAttachment[], focusEditor?: () => void) {
  const attachButton = useRef<HTMLButtonElement>(null);
  const tileButtons = useRef(new Map<number, HTMLButtonElement>());
  const removed = useRef<{ at: number; list: readonly ComposeAttachment[] } | null>(null);
  useLayoutEffect(() => {
    const removal = removed.current;
    if (!removal || list === removal.list) return;
    removed.current = null;
    const next = tileButtons.current.get(removal.at) ?? tileButtons.current.get(list.length - 1);
    const target = next ?? attachButton.current;
    if (target && !target.disabled) target.focus({ preventScroll: true });
    else focusEditor?.();
  }, [list, focusEditor]);
  return {
    attachButton,
    track: (at: number, button: HTMLButtonElement | null) => {
      if (button) tileButtons.current.set(at, button);
      else tileButtons.current.delete(at);
    },
    remember: (at: number) => {
      removed.current = { at, list };
    },
  };
}

export function usePickedFile(list: readonly ComposeAttachment[]) {
  const [picked, setPicked] = useState<ComposeAttachment | null>(null);
  const active = picked !== null && list.includes(picked) ? picked : null;
  const restore = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    if (active !== null) return;
    const focus = restore.current;
    restore.current = null;
    if (focus) queueMicrotask(focus);
  }, [active]);
  const close = () => setPicked(null);
  return { active, setPicked, restore, close };
}

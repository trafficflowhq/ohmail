/**
 * THE DOCK'S BOX at a phone's foot, and the frame's own word that it stands there. The frame's sheets read
 * `data-docked` on the frame: a `:has()` asking for the dock below it restyled the whole frame, every row of its list
 * included, whenever anything there was drawn.
 */
import type { ReactNode } from "react";

function dockMark(box: HTMLElement | null): (() => void) | undefined {
  const frame = box?.closest(".fr-frame");
  if (!frame) return;
  frame.setAttribute("data-docked", "");
  return () => frame.removeAttribute("data-docked");
}

export function DockBox({ children }: { readonly children: ReactNode }) {
  return (
    <div className="fr-dockbox" ref={dockMark}>
      {children}
    </div>
  );
}

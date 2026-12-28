import type { EventBlockProps } from "./EventChip.js";

export function ResizeEdge({
  edge,
  label,
  name,
  describedBy,
  onResizeKey,
}: {
  edge: "start" | "end";
  label: string;
  name: string;
  describedBy?: string;
  onResizeKey?: EventBlockProps["onResizeKey"];
}) {
  return (
    <button
      type="button"
      className="oh-control oh-ev-hd"
      data-edge={edge}
      aria-label={`${label} ${name}`}
      aria-describedby={describedBy}
      aria-keyshortcuts="ArrowUp ArrowDown"
      onKeyDown={(event) => {
        if (event.altKey || event.shiftKey || event.ctrlKey || event.metaKey) return;
        if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
        // Use the same resize action and cancellation as the shortcut on the event button.
        onResizeKey?.({
          ...event,
          altKey: true,
          shiftKey: edge === "start",
          preventDefault: () => event.preventDefault(),
          stopPropagation: () => event.stopPropagation(),
        });
      }}
    />
  );
}

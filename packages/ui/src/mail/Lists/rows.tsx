import type { ReactNode, Ref } from "react";

/** Each group names its list of messages. Selection belongs to the individual controls. */
export function Rows({
  children,
  rowsRef,
  label,
  listLabel,
  group,
}: {
  children: ReactNode;
  rowsRef?: Ref<HTMLDivElement>;
  label?: string;
  /** Names a list whose rows are list items. */
  listLabel?: string;
  many?: boolean;
  group?: boolean;
}) {
  return (
    <div ref={rowsRef} className="oh-rows" role={group ? "group" : "list"} aria-label={label ?? listLabel}>
      {children}
    </div>
  );
}

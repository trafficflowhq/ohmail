import type { ReactNode } from "react";

/** Each group names its list of messages. Selection belongs to the individual controls. */
export function Rows({
  children,
  label,
  listLabel,
  group,
}: {
  children: ReactNode;
  label?: string;
  /** Names a list whose rows are list items. */
  listLabel?: string;
  many?: boolean;
  group?: boolean;
}) {
  return (
    <div className="oh-rows" role={group ? "group" : "list"} aria-label={label ?? listLabel}>
      {children}
    </div>
  );
}

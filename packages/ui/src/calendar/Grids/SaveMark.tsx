import { Icon } from "../../icons/Icon.js";

export type SaveMarkKind = "warn" | "device" | "server";
export function SaveMark({ kind }: { kind: SaveMarkKind }) {
  return (
    <span className="oh-cal-stage" data-save={kind} aria-hidden>
      {kind === "warn" ? (
        <Icon name="warn" size={16} />
      ) : (
        <svg viewBox="0 0 10 10" width="10" height="10">
          <circle cx={5} cy={5} r={3.75} stroke="currentColor" fill="none" strokeWidth={1.5} />
          {kind === "server" && <path fill="currentColor" d="M 5 1.25 a 3.75 3.75 0 0 0 0 7.5 Z" />}
        </svg>
      )}
    </span>
  );
}

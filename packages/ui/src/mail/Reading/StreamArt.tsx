import type { ReactNode } from "react";
import "./stream-art.css";

export interface StreamArtProps {
  ariaLabel: string;
  caption?: string;
  children: ReactNode;
}

/** Figure wrapper for inline stream illustrations. */
export function StreamArt({ ariaLabel, caption, children }: StreamArtProps) {
  return (
    <figure className="oh-stream-art" role="img" aria-label={ariaLabel}>
      {children}
      {caption ? <figcaption className="oh-stream-art-caption">{caption}</figcaption> : null}
    </figure>
  );
}

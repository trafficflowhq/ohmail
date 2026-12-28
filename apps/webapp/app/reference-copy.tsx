"use client";

import { useState } from "react";

/**
 * THE COPY BUTTON FOR AN ERROR REFERENCE, WITH ITS OWN COPIED STATE. The state lives here, and the
 * parent keys the element by the digest, so a slow clipboard write for an earlier reference cannot
 * land its "copied" on a later one.
 */
export function ReferenceCopy({ digest, className, copyLabel, copiedLabel }: {
  digest: string;
  className: string;
  copyLabel: string;
  copiedLabel: string;
}) {
  const [copied, setCopied] = useState(false);

  return (
    <button
      type="button"
      className={className}
      onClick={async () => {
        // A clipboard write is refused outright in an insecure context and can be denied at
        // any time. It must not throw here, and it does not have to succeed: the reference
        // is selectable text on the page either way.
        try {
          await navigator.clipboard.writeText(digest);
          setCopied(true);
        } catch {
          setCopied(false);
        }
      }}
    >
      {copied ? copiedLabel : copyLabel}
    </button>
  );
}
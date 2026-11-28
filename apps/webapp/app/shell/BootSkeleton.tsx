"use client";

import { useMemo, type ReactNode } from "react";
import { RowsShape } from "@ohmail/ui/base";
import { useLoadingGrace } from "@ohmail/app-logic/session/loading-grace";
import { OpeningFrame, useSignal } from "@ohmail/app/frame";
import { browserWindowFacts } from "@ohmail/app/host/browser";
import { useThemeLook } from "@ohmail/app/mail";

/** Wait for a slow load before drawing the shape of the mail that's still owed. */
export const BOOT_SKELETON_GRACE_MS = 300;

export function BootSkeleton({ active }: { active: boolean }) {
  const show = useLoadingGrace(active, BOOT_SKELETON_GRACE_MS);
  return show ? <RowsShape within /> : null;
}

/** The shared mail frame before a desktop window has an engine to give it. */
export function WindowOpening({ children, kept }: { children?: ReactNode; kept?: ReactNode }) {
  const windowFacts = useMemo(() => browserWindowFacts(window), []);
  const facts = useSignal(windowFacts);
  const look = useThemeLook();
  const show = useLoadingGrace(true, BOOT_SKELETON_GRACE_MS);
  return (
    <div className="gate-boot" aria-busy={children ? undefined : true}>
      <OpeningFrame facts={facts} look={look} show={show || kept != null} status={children} kept={kept} />
    </div>
  );
}

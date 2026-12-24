import type { ReactNode } from "react";
import { StepDots } from "@ohmail/ui/base";
import { SETUP_STAGES } from "../setup-progress.js";

/**
 * HOW FAR A NEW ACCOUNT IS, at its first page (a household invite, a server's first account): the same mark every
 * later step carries, at the first of its stages. `said` is what a screen reader hears of it.
 */
export function Steps({ said }: { said: string }): ReactNode {
  return <StepDots label={said} steps={SETUP_STAGES.length} at={0} sub={`1/${SETUP_STAGES.length}`} />;
}

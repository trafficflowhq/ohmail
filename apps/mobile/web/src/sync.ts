import { startSyncScheduler, type SyncSchedulerOptions } from "@ohmail/app-logic/session/sync-scheduler";
import { bookedResurfaceTimes, createResurfaceWatch, winningStates, type OhmailEngine } from "./engine-package";

export function startPhoneSync(
  engine: OhmailEngine,
  pairedMail: boolean,
  options: Pick<SyncSchedulerOptions, "onStatus" | "online" | "pushWakes">,
): () => void {
  if (!pairedMail) return startSyncScheduler(engine, options);

  const resurface = createResurfaceWatch();
  return startSyncScheduler(engine, {
    ...options,
    foregroundPollDelay: (steady, poll) =>
      resurface.delay(steady, bookedResurfaceTimes(winningStates(engine.read()).values()), Date.now(), poll),
  });
}

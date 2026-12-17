import { phoneChangeWait } from "@ohmail/app-logic/session/change-wait";
import { startSyncScheduler, type SyncSchedulerOptions } from "@ohmail/app-logic/session/sync-scheduler";
import { bookedResurfaceTimes, createResurfaceWatch, winningStates, type OhmailEngine } from "./engine-package";

export function startPhoneSync(
  engine: OhmailEngine,
  pairedMail: boolean,
  options: Pick<SyncSchedulerOptions, "onStatus" | "online" | "pushWakes"> & {
    listen?: Parameters<typeof phoneChangeWait>[0];
  },
): () => void {
  if (!pairedMail) return startSyncScheduler(engine, options);

  const resurface = createResurfaceWatch();
  const listen = options.listen;
  return startSyncScheduler(engine, {
    ...options,
    wake: listen ? phoneChangeWait(listen) : null,
    foregroundPollDelay: (steady, poll) =>
      resurface.delay(steady, bookedResurfaceTimes(winningStates(engine.read()).values()), Date.now(), poll),
  });
}

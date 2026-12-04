import type { EngineWakeScheduler } from "./engine/options.js";

/** Default one-shot platform wake-up for the public engine constructor. */
export const scheduleEngineWake: EngineWakeScheduler = (delayMs, work) => {
  const timer = setTimeout(work, Math.min(2_147_483_647, delayMs));
  if (typeof timer === "object") timer.unref?.();
  return () => clearTimeout(timer);
};

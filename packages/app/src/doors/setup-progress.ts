import type { OnboardingStep } from "@ohmail/app-logic/doors/onboarding";

/** The five stages shared by account setup and mailbox onboarding. */
export const SETUP_STAGES = ["account", "mailbox", "organize", "read", "decisions"] as const;

export const SETUP_SCREENS = {
  account: ["welcome"],
  mailbox: ["choose", "mailbox"],
  organize: ["elsewhere", "consent", "window", "ai", "provider"],
  read: ["pull"],
  decisions: ["decide", "summary", "pair"],
} as const;

export function setupStageIndex(step: OnboardingStep | null): number {
  return Math.max(
    0,
    SETUP_STAGES.findIndex((stage) => SETUP_SCREENS[stage].some((screen) => screen === step)),
  );
}

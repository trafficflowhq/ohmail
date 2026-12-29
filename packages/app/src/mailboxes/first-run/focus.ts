/**
 * As a step opens, its first field, chosen radio or forward verb takes focus so Enter submits the step.
 * A place the person chose inside the stage stays. The two questions are the kit's dialog (`parts.tsx`): it takes
 * the keys as it is asked, keeps them while it stands, and gives them back to where the person was.
 */
import { useLayoutEffect, type KeyboardEvent, type RefObject } from "react";
import { isComposingKey } from "@ohmail/ui/base";
import type { OnboardingStep } from "@ohmail/app-logic/doors/onboarding";

/**
 * Escape ASKS rather than acts, heard in a field too: a form you cannot leave is a trap. A composing character's own
 * Escape belongs to the input method; a held repeat only widens a list and must not act. True means: take the key,
 * and act once.
 */
export function takeSetupEscape(event: KeyboardEvent<HTMLElement>): boolean {
  if (event.key !== "Escape" || event.defaultPrevented) return false;
  if (isComposingKey(event.nativeEvent)) return false;
  event.preventDefault();
  return !event.repeat;
}

/**
 * The same hold as `takeSetupEscape`, for the plain event the stage element itself receives. A composing character's
 * Escape belongs to the input method, a held repeat must not act, and a key some handler already took is never taken
 * again. True means: this is the one press to act on.
 */
export function takeStageEscape(event: globalThis.KeyboardEvent): boolean {
  if (event.key !== "Escape" || event.defaultPrevented) return false;
  if (isComposingKey(event)) return false;
  event.preventDefault();
  return !event.repeat;
}

/** Where ↵ belongs as a step opens. */
const STEP_ENTRY =
  'input:not([type="hidden"]):enabled, [role="radiogroup"]:not([data-kind="switch"]) > [role="radio"][aria-checked="true"]:not(:disabled), button[type="submit"]:enabled';

/** A step's first control that can be pressed, where it has no field and no live forward verb. */
const FIRST_CONTROL =
  'button:enabled, input:not([type="hidden"]):enabled, select:enabled, textarea:enabled, a[href], [tabindex="0"]:not(:disabled)';

function focusFirst(root: HTMLElement, selector: string): boolean {
  for (const control of root.querySelectorAll<HTMLElement>(selector)) {
    if (control.closest("[hidden], [inert]")) continue;
    control.focus({ preventScroll: true });
    if (root.ownerDocument.activeElement === control) return true;
  }
  return false;
}

export function useStepEntry(
  root: RefObject<HTMLElement | null>,
  step: OnboardingStep | "review" | null,
): void {
  useLayoutEffect(() => {
    const stage = root.current;
    if (stage === null || step === null) return;
    const form = stage.querySelector<HTMLFormElement>('form[tabindex="-1"]');
    const active = stage.ownerDocument.activeElement;
    if (active !== stage && active !== form && stage.contains(active)) return;
    /* The review whose read failed holds the keys on its one answer, else the stage itself. */
    if (step === "review") {
      /* A control the person chose elsewhere keeps the keys: only lost ones are taken. */
      if (active !== null && active !== stage && active !== stage.ownerDocument.body) return;
      if (!focusFirst(stage, ".oh-page-acts button:enabled:only-child")) stage.focus({ preventScroll: true });
      return;
    }
    /* On the mailbox question, the mailboxes come first in document order, ahead of the leaving verb. */
    const entry = step === "choose" ? `.oh-page-material button:enabled, ${STEP_ENTRY}` : STEP_ENTRY;
    if (focusFirst(stage, entry)) return;
    const material = stage.querySelector<HTMLElement>(".oh-page-material");
    if (material !== null && focusFirst(material, FIRST_CONTROL)) return;
    /* Recheck the entry while the form or stage holds focus so Continue gets it when the holder check answers. */
    (form ?? stage).focus({ preventScroll: true });
  });
}

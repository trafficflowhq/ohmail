import { fireEvent } from "@testing-library/react";
import { menuItem, seatedList } from "./_finders.js";

function actions(root: ParentNode): HTMLButtonElement | null {
  return seatedList(root)?.querySelector<HTMLButtonElement>('button[aria-label="Ohbox actions"]') ?? null;
}

/** Mark all read as the head of a window shows it: a button that names how many it turns. */
function headButton(root: ParentNode): HTMLButtonElement | null {
  return [...(seatedList(root)?.querySelectorAll<HTMLButtonElement>(".oh-listhead-aside button") ?? [])]
    .find((button) => /^Mark (all|the 1)\b/.test(button.getAttribute("aria-label") ?? "")) ?? null;
}

/** The command ready to press: the head's own button, else the item of the list menu a phone keeps. */
export function openMarkAll(root: ParentNode): HTMLButtonElement | null {
  const button = headButton(root);
  if (button) return button;
  const trigger = actions(root);
  if (!trigger) return null;
  if (trigger.getAttribute("aria-expanded") !== "true") fireEvent.click(trigger);
  const item = menuItem("Mark all read");
  return item instanceof HTMLButtonElement && item.getAttribute("role") === "menuitem" ? item : null;
}

/** Read the count Mark all read shows. Only a disabled command means zero. */
export function headCount(root: ParentNode): string | null {
  const button = headButton(root);
  if (button)
    return button.getAttribute("aria-disabled") === "true" ? "0" : /\d[\d,.]*/.exec(button.getAttribute("aria-label")!)?.[0] ?? null;
  const trigger = actions(root);
  if (!trigger) return null;
  const open = trigger.getAttribute("aria-expanded") === "true";
  try {
    const item = openMarkAll(root);
    if (!item) return null;
    return item.disabled ? "0" : item.querySelector("small")?.textContent ?? null;
  } finally {
    if (!open && trigger.getAttribute("aria-expanded") === "true") fireEvent.click(trigger);
  }
}

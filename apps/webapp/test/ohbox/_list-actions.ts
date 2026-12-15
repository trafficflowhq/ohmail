import { fireEvent } from "@testing-library/react";
import { menuItem, seatedList } from "./_finders.js";

function actions(root: ParentNode): HTMLButtonElement | null {
  return seatedList(root)?.querySelector<HTMLButtonElement>('button[aria-label="Ohbox actions"]') ?? null;
}

/** Open the list menu and leave the command ready to press. */
export function openMarkAll(root: ParentNode): HTMLButtonElement | null {
  const trigger = actions(root);
  if (!trigger) return null;
  if (trigger.getAttribute("aria-expanded") !== "true") fireEvent.click(trigger);
  const item = menuItem("Mark all read");
  return item instanceof HTMLButtonElement && item.getAttribute("role") === "menuitem" ? item : null;
}

/** Read the count the menu shows beside Mark all read. Only a disabled command means zero. */
export function headCount(root: ParentNode): string | null {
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

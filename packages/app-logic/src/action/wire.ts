/**
 * ACTION'S SETTINGS AND PRESSES ON THE WIRE (`GET/PATCH /account/screening`, `needsAction`): the shapes this side
 * sends and reads, as the server answers them.
 */
import type { NeedsActionEdit, NeedsActionOutcome, NeedsActionView } from "@ohmail/wire";

export type ActionOutcome = NeedsActionOutcome;

export type ActionEdit = NeedsActionEdit;

/** What came back to where it came from: the letters, and their origin folders in the order News, Receipts, Screened out. */
export type ActionReturned = NonNullable<NeedsActionView["returned"]>;

export type ActionSettings = NeedsActionView;

/** Reads and changes Action's settings: the host's screening wire. */
export interface ActionWire {
  read(): Promise<ActionSettings>;
  change(edit: ActionEdit): Promise<ActionSettings>;
}

const strings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((entry) => typeof entry === "string");

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

/** Older screening endpoints can answer with the general screening preference. */
export function isActionSettings(value: unknown): value is ActionSettings {
  if (typeof value !== "object" || value === null) return false;
  const view = value as Partial<ActionSettings>;
  if (
    typeof view.on !== "boolean" ||
    typeof view.aiEnabled !== "boolean" ||
    !Array.isArray(view.excluded) ||
    !view.excluded.every(
      (entry) =>
        entry !== null &&
        typeof entry === "object" &&
        typeof entry.value === "string" &&
        typeof entry.learned === "boolean",
    ) ||
    !strings(view.recent)
  )
    return false;
  if (
    view.returned !== undefined &&
    (!view.returned ||
      !strings(view.returned.ids) ||
      !strings(view.returned.places) ||
      (view.returned.count !== undefined &&
        (!isCount(view.returned.count) || view.returned.count < view.returned.ids.length)))
  )
    return false;
  if (view.settledAt !== undefined && typeof view.settledAt !== "string") return false;
  const { off } = view;
  return (
    off === undefined ||
    (off !== null &&
      typeof off.settledAt === "string" &&
      isCount(off.returned) &&
      strings(off.places) &&
      (off.since === null || typeof off.since === "string") &&
      (off.screenedSince === null || typeof off.screenedSince === "string"))
  );
}

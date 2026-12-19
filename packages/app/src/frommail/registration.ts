import type { ComponentType } from "react";
import type { PaneProps, PlaceEntry } from "../frame/contract.js";

export function fromMailPlaceWith(
  List: ComponentType<PaneProps>,
  Reading: ComponentType<PaneProps>,
): PlaceEntry {
  return { id: "frommail", body: "frommail", rail: null, panes: { kind: "columns", List, Reading } };
}

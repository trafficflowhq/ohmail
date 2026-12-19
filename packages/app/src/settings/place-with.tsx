import type { PaneProps, PlaceEntry, PlacePanes } from "../frame/contract.js";
import type { SettingsBeside, SettingsPanes } from "./contract.js";
import { useEffect, type ComponentType } from "react";
import { useFrame } from "../frame/commands.js";
import { menuOf, shownOf } from "./menu.js";
import type { SettingsPartProps } from "./SettingsList.js";

export type SettingsAbove = NonNullable<Extract<PlacePanes, { kind: "columns" }>["Above"]>;

/**
 * Settings as a place of the frame: the menu in the list's column, the section in the reading column. The shell
 * hands every pane (the new ones, and today's nodes standing in until their task replaces them) and its own way
 * between sections, which runs through its leave hold. Nothing here defaults either.
 */
export function settingsPlaceWith(
  sections: SettingsPanes | null | (() => SettingsPanes),
  useBeside: () => SettingsBeside,
  Above: SettingsAbove | undefined,
  SettingsList: ComponentType<SettingsPartProps>,
  SettingsReading: ComponentType<SettingsPartProps>,
): PlaceEntry {
  const usePanes = typeof sections === "function" ? sections : () => sections;
  function List(props: PaneProps) {
    const { host } = useFrame();
    const panes = usePanes();
    const beside = useBeside();
    // A direct route can start the pane alongside the two columns.
    const pane = shownOf(props.route.sub, menuOf(host, panes), props.plan.columns, beside.startAt);
    useEffect(() => {
      void pane?.preload?.().catch(() => {});
    }, [pane]);
    return <SettingsList {...props} panes={panes} beside={beside} />;
  }
  function Reading(props: PaneProps) {
    return <SettingsReading {...props} panes={usePanes()} beside={useBeside()} />;
  }
  return {
    id: "settings",
    body: "settings",
    rail: null,
    panes: { kind: "columns", List, Reading, ...(Above ? { Above } : {}) },
  };
}

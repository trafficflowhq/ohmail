import type { ReactNode } from "react";
import { SettingNote, SettingsSheet } from "@ohmail/ui/mail";
import { useText } from "../../text/index.js";
import type { WayOutModel } from "./model.js";
import "./placement.css";

/**
 * A pane's rows in a window that cannot ask a second factor: they say what the web's say, and every verb on them
 * opens the section in the browser. Nothing is sent from here, and no form or question opens here.
 */
export interface Outside {
  /** Where the verbs lead, in words: a verb's name ends with it. */
  readonly leads: string;
  open(): void;
}

/** A verb's whole name: what it does, and where that is done when it is not done here. */
export const nameWith = (name: string, outside: Outside | undefined): string =>
  outside ? `${name} · ${outside.leads}` : name;

/** What a pane's rows need to leave for the browser. `onServer`: the page is on the person's own server. */
export function useOutside(way: WayOutModel, onServer: boolean): Outside {
  const t = useText("settings");
  return { leads: t(onServer ? "webOpenServer" : "webOpen"), open: way.open };
}

/** The last press started no browser: that, and where the page is. */
export function NoBrowser({ onServer }: { readonly onServer?: boolean }) {
  return (
    <SettingNote warn>{useText("settings")(onServer ? "webNoBrowserServer" : "webNoBrowser")}</SettingNote>
  );
}

/** A pane's rows, under the sheet that says no browser started where that is so. */
export function OutsideRows(p: {
  readonly way: WayOutModel;
  readonly onServer: boolean;
  readonly children: ReactNode;
}) {
  return (
    <>
      {p.way.noBrowser ? (
        <SettingsSheet hot>
          <div className="account-no-browser">
            <NoBrowser onServer={p.onServer} />
          </div>
        </SettingsSheet>
      ) : null}
      {p.children}
    </>
  );
}

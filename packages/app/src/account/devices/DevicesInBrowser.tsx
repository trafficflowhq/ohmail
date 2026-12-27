import type { PaneSheet } from "../../settings/contract.js";
import { OutsideRows, useOutside, useWayOut, WayOutPane, type WayOutDoor } from "../way-out/index.js";
import { DevicesPane } from "./DevicesPane.js";
import { devicesListed, type DevicesLists, type DevicesModel } from "./model.js";

/** The pane at rest, each of its verbs the way to the browser: it holds no door, so nothing can be sent from it. */
const outsideModel = ({ sessions, codes }: DevicesLists, open: () => void): DevicesModel => ({
  // Only an account's own server is behind such a window, and it ends the other browser sessions in one act.
  list: { at: "read", ...devicesListed(sessions, true) },
  codes,
  name: "",
  made: null,
  working: null,
  question: null,
  problem: null,
  told: null,
  nothingRan: false,
  ask: null,
  type: open,
  add: open,
  copy: open,
  done: open,
  revokeCode: open,
  askRemove: open,
  askSignOutWeb: open,
  confirm: open,
  dismiss: open,
  retry: open,
});

/**
 * Devices in a window that cannot ask a second factor: the web's lines over what the host read, each verb the way to
 * the browser. Where nothing was read for the account in view (`lists` null), the card.
 */
export function DevicesInBrowser({
  lists,
  door,
  onServer,
  sheet,
}: {
  readonly lists: DevicesLists | null;
  readonly door: WayOutDoor;
  readonly onServer: boolean;
  readonly sheet: PaneSheet;
}) {
  const way = useWayOut(door, "devices");
  const outside = useOutside(way, onServer);
  // An account in view is signed in here at least: an answer that lists nobody says nothing.
  if (lists === null || lists.sessions.length === 0) {
    return sheet(<WayOutPane model={way} onServer={onServer} />);
  }
  return (
    <DevicesPane
      model={outsideModel(lists, outside.open)}
      outside={outside}
      sheet={(body, foot, count) =>
        sheet(
          <OutsideRows way={way} onServer={onServer}>
            {body}
          </OutsideRows>,
          foot,
          count,
        )
      }
    />
  );
}

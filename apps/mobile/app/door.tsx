/**
 * The door's route: the page that stands while no mailbox is open (the ways in, the list of servers), and over an
 * open one when its page asks for the list. Below the status bar, as the shell's route is; the page is handed the
 * other edges as facts.
 */
import { useState } from "react";
import { View } from "react-native";

import { takeDoorAsk } from "../src/shell/door-at";
import { DoorScreen } from "../src/shell/DoorScreen";
import { usePageGround } from "../src/shell/page-ground";
import { useTopPad } from "../src/ui/base";
import { SurfaceBoundary } from "../src/ui/ErrorBoundary";

export default function Door() {
  /* Under the boundary, as every route stands under one. */
  return (
    <SurfaceBoundary surface="shell">
      <DoorRoute />
    </SurfaceBoundary>
  );
}

function DoorRoute() {
  const pad = useTopPad(0);
  /* The strip under the status bar stands on the page's own ground. */
  const ground = usePageGround();
  /* Where a page asked the door to open, taken once at this mount; never read from the route. */
  const [asked] = useState(takeDoorAsk);
  return (
    <View style={{ flex: 1, paddingTop: pad, backgroundColor: ground }}>
      <DoorScreen asked={asked} top={pad} />
    </View>
  );
}

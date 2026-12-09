/**
 * THE ROOT: which of the two pages stands, from the connection's state (`gateFor`, pure). A session the shell holds
 * opens the shared views (`app/shell.tsx`); everything else that has a page is the door's (`app/door.tsx`): the ways
 * in, the list of servers, a connect in flight, a refusal. The launch instant before the keystore answered is the
 * page's own ground and nothing else; a connect that upgrades this phone's store keeps its own screen, which counts
 * the upgrade.
 */
import { Redirect } from "expo-router";
import { View } from "react-native";

import { useConnection } from "../src/net/connection";
import { usePageGround } from "../src/shell/page-ground";
import { gateFor } from "../src/state/gate";
import { SurfaceBoundary } from "../src/ui/ErrorBoundary";
import { BootShell } from "../src/ui/Skeleton";

export default function Root() {
  /* Under the boundary, as every route stands under one. */
  return (
    <SurfaceBoundary surface="shell">
      <RootRoute />
    </SurfaceBoundary>
  );
}

function RootRoute() {
  const conn = useConnection();
  const ground = usePageGround();
  const verdict = gateFor(conn.state, conn.profiles.length);
  if (verdict.to === "boot") return <View style={{ flex: 1, backgroundColor: ground }} />;
  if (verdict.to === "connecting" && verdict.migrating !== undefined) return <BootShell migrating={verdict.migrating} />;
  /* The shell's route stands a session's own update answer and account wall over the page. */
  if (verdict.to === "shell" || verdict.to === "update" || verdict.to === "wall") return <Redirect href="/shell" />;
  return <Redirect href="/door" />;
}

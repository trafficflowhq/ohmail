/**
 * THE ROOT: which of the two pages stands, from the connection's state (`gateFor`, pure). A session the shell holds
 * opens the shared views (`app/shell.tsx`); the ways in, the list of servers and a refusal are the door's page
 * (`app/door.tsx`). Before that, from the launch instant until this phone's own copy is open, the start stands on the
 * page's ground (`Start.tsx`); a connect that upgrades this phone's store keeps its own screen, which counts the upgrade.
 */
import { Redirect } from "expo-router";

import { useConnection } from "../src/net/connection";
import { Start } from "../src/shell/Start";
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
  const verdict = gateFor(conn.state, conn.profiles.length);
  if (verdict.to === "connecting" && verdict.migrating !== undefined) return <BootShell migrating={verdict.migrating} />;
  if (verdict.to === "boot" || verdict.to === "connecting") return <Start opening={verdict.to === "connecting"} />;
  /* The shell's route stands a session's own update answer and account wall over the page. */
  if (verdict.to === "shell" || verdict.to === "update" || verdict.to === "wall") return <Redirect href="/shell" />;
  return <Redirect href="/door" />;
}

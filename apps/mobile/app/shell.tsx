/**
 * The shell's route: the web view with the shared views, while the connection holds a shell
 * session, below the status bar (the page is handed the other edges as facts). Anything else is
 * the gate's to place, so this route sends it back to the root. Under the shell's own boundary,
 * as every route stands under one.
 *
 * Two answers of the session's own server stand over the page: an app too old for it (or a server
 * being updated), and an account the service refused. Each has its own surface with its ways out,
 * and the page comes back when the answer is lifted.
 */
import { Redirect } from "expo-router";
import { useEffect, useState, useSyncExternalStore } from "react";
import { View } from "react-native";

import { accessLock, accessSessionIsCurrent, onAccessLock } from "../src/net/access-lock";
import { readAccess } from "../src/net/account";
import { useConnection } from "../src/net/connection";
import type { ShellSession } from "../src/net/pairing";
import { onUpdateAnswer, updateAnswer } from "../src/net/update-answer";
import { ShellScreen } from "../src/shell/ShellScreen";
import { usePageGround } from "../src/shell/page-ground";
import { useTopPad } from "../src/ui/base";
import { storedVerdict, verdictsReady, verdictsSettled } from "../src/state/access-verdict";
import { gateFor } from "../src/state/gate";
import { AccountWall } from "../src/ui/AccountWall";
import { SurfaceBoundary } from "../src/ui/ErrorBoundary";
import { UpdateCard } from "../src/ui/UpdateCard";
import { APP } from "../src/variant-native";

export default function Shell() {
  return (
    <SurfaceBoundary surface="shell">
      <ShellRoute />
    </SurfaceBoundary>
  );
}

const FIRST_ACCESS_CHECK_MS = 3_000;

/** Whether an account with no saved verdict is asked before its first paint. A calendar session may not ask: its server
    answers that read with a refusal, and a closed account is heard on the calendar's own first read. */
const asksFirst = (session: ShellSession) => session.profile.flavor === "managed" && APP.app !== "ohcal";

function useFirstPaint(session: ShellSession | null, updating: boolean): boolean {
  const [checked, setChecked] = useState<ShellSession | null>(null);
  useEffect(() => {
    if (session === null || session.standalone || updating || checked === session) return;
    let cancelled = false;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    const finish = () => {
      clearTimeout(deadline);
      if (!cancelled) {
        cancelled = true;
        setChecked(session);
      }
    };
    // The network gets a deadline once the saved verdict is known.
    void verdictsSettled().then(() => {
      if (cancelled) return;
      const stored = storedVerdict(session.profile.id);
      if (stored === "open" || (stored === null && !asksFirst(session))) {
        finish();
        return;
      }
      deadline = setTimeout(finish, FIRST_ACCESS_CHECK_MS);
      void readAccess(session).then(finish);
    });
    return () => {
      cancelled = true;
      clearTimeout(deadline);
    };
  }, [session, updating, checked]);

  if (session === null || session.standalone) return true;
  if (!verdictsReady()) return false;
  const stored = storedVerdict(session.profile.id);
  return stored === "open" ||
    (stored === null && (!asksFirst(session) || checked === session));
}

function ShellRoute() {
  const conn = useConnection();
  const pad = useTopPad(0);
  /* The strip under the status bar stands on the page's own ground. */
  const ground = usePageGround();
  const locked = useSyncExternalStore(onAccessLock, accessLock, accessLock);
  const heard = useSyncExternalStore(onUpdateAnswer, updateAnswer, updateAnswer);
  const session = conn.state.k === "shell" ? conn.state.session : null;
  /* An answer from ANOTHER server (the last pairing's) says nothing of this one, and this phone's own mailbox has no
     server to answer it. */
  const update = heard !== null && session !== null && !session.standalone && heard.origin === session.profile.origin
    ? heard : null;
  const lock = session !== null && accessSessionIsCurrent(session.lifetime) ? locked : null;
  const verdict = gateFor(conn.state, conn.profiles.length, lock, update);
  const mayPaint = useFirstPaint(session, update !== null);
  if (session === null) return <Redirect href="/" />;
  /* THE SENTENCE ABOUT THE APP COMES FIRST: an app too old to speak to its server cannot read its account verdict. */
  if (verdict.to === "update") return <UpdateCard answer={verdict.answer} server={session.profile} onRetry={conn.retryUpdate} />;
  /* A refused account reads no mail behind its wall; the mailbox and this phone's copy are untouched. */
  if (verdict.to === "wall") return <AccountWall facts={verdict.facts} session={session} />;
  return (
    <View style={{ flex: 1, paddingTop: pad, backgroundColor: ground }}>
      {mayPaint && !session.lifetime.aborted ? <ShellScreen key={session.ownerKey} session={session} top={pad} /> : null}
    </View>
  );
}

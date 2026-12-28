import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { listSurface } from "@ohmail/app-logic/calendar";
import { useEngineOrNull, useSyncStatus } from "@ohmail/app-logic/engine";
import { useLoadingGrace } from "@ohmail/app-logic/session/loading-grace";
import { useBrowserOnline } from "@ohmail/app-logic/session/browser-online";
import { SYNC_FAILURE_STREAK } from "@ohmail/app-logic/session/sync-scheduler";
import { Empty, RowsShape, RefusalLine } from "@ohmail/ui/base";
import { useFrame, useNotice } from "../frame/commands.js";
import { useText } from "../text/index.js";

type Read = { pending: boolean; failure?: "stalled" | "failed" | "sign_in_refused"; retry: () => void };
const Selection = createContext<{ key?: string; choose: (key: string) => void }>({ choose: () => {} });
export const useSelectedChange = () => useContext(Selection).key;
export const useChooseChange = () => useContext(Selection).choose;
const Patterns = createContext<Read | null>(null);
export function useMailPatterns() {
  return useContext(Patterns) !== null;
}

function Reconnecting() {
  const sync = useSyncStatus();
  const t = useText("frame");
  useNotice(
    sync.failures >= SYNC_FAILURE_STREAK
      ? { kind: "reconnecting", title: t("connection.reconnecting.title") }
      : null,
  );
  return null;
}

export function CalendarPatterns({ pending, children }: { pending: boolean; children: ReactNode }) {
  const { host, route } = useFrame();
  const [key, choose] = useState<string>();
  useEffect(() => {
    if (!route.open) choose(undefined);
  }, [route.open]);
  const { engine } = host;
  const online = useBrowserOnline();
  const bound = useEngineOrNull();
  const t = useText("frame");
  useNotice(!online ? { kind: "offline", title: t("connection.offline.title") } : null);
  const state = () => {
    const answer = engine.calendarRead?.();
    return answer?.kind === "failed" && answer.word === "sign_in_refused" ? answer.word : answer?.kind;
  };
  const outcome = useSyncExternalStore((listener) => engine.subscribe(listener), state, state);
  useEffect(() => engine.observeCalendar?.(), [engine]);
  const owed = useRef<typeof engine | null>(null);
  useEffect(() => {
    if (owed.current && owed.current !== engine) owed.current = null;
    if (!pending || outcome === "ok" || outcome === "sign_in_refused") {
      owed.current = null;
      return;
    }
    if (!online) {
      if (outcome === undefined || outcome === "pending" || outcome === "failed" || outcome === "stalled")
        owed.current = engine;
      return;
    }
    if (
      outcome === undefined ||
      ((outcome === "failed" || outcome === "stalled") && owed.current === engine)
    ) {
      owed.current = null;
      void engine.readCalendar?.();
    }
  }, [pending, online, engine, outcome]);
  const failure =
    pending && (outcome === "failed" || outcome === "stalled" || outcome === "sign_in_refused")
      ? outcome
      : undefined;
  const retry = () => {
    if (failure === "sign_in_refused" && typeof host.session.recover === "function")
      host.session.recover("signIn");
    else void engine.readCalendar();
  };
  return (
    <Selection.Provider value={{ key, choose }}>
      <Patterns.Provider value={{ pending, failure, retry }}>
        {online && bound && <Reconnecting />}
        {children}
      </Patterns.Provider>
    </Selection.Provider>
  );
}

/** Rows already known win, even while a replacement read is in flight. */
export function CalendarList({
  count = 0,
  pending = false,
  children,
  legacy,
  label,
}: {
  count?: number;
  pending?: boolean;
  children?: ReactNode;
  legacy?: ReactNode;
  label?: string;
}) {
  const read = useContext(Patterns);
  const t = useText("calendar");
  const surface = listSurface({ settled: !read?.pending, count, pending });
  const show = useLoadingGrace(!!read && (surface === "pending" || surface === "skeleton"));
  if (!read) return legacy ?? children;
  if (surface === "content") return children;
  if (surface === "empty") return label ? <Empty label={label} /> : children;
  if (!show) return null;
  if (!read.failure)
    return (
      <>
        <RowsShape within />
        <span className="oh-vh" role="progressbar" aria-label={t("loading")} />
      </>
    );
  const signIn = read.failure === "sign_in_refused";
  return (
    <RefusalLine way={{ label: t(signIn ? "signIn" : "tryRead"), onPress: read.retry }}>
      {t(signIn ? "signInRequired" : "readFailed")}
    </RefusalLine>
  );
}

"use client";

import { subscribeBrowserNetwork } from "@ohmail/app-logic/session/browser-online";
import { reportError } from "@ohmail/app-logic/session/report-events";
import {
  Component,
  Suspense,
  createContext,
  lazy,
  useContext,
  useEffect,
  useId,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type ComponentType,
  type LazyExoticComponent,
  type ReactElement,
  type ReactNode,
} from "react";
import { Button, useSaidOnArrival } from "@ohmail/ui/base";
import { useText } from "../text/index.js";

// Register at construction, including views brought in by another view.
// A first pass or a real visit removes a view only after it resolves. The
// registry must not keep a per-session stage and its host alive on sign-out.
type Preload = () => Promise<void>;
const remaining = new Set<WeakRef<Preload>>();

export function nextView(offered?: ReadonlySet<Preload>): Preload | undefined {
  for (const entry of remaining) {
    const preload = entry.deref();
    if (preload && offered && !offered.has(preload)) continue;
    remaining.delete(entry);
    if (preload) {
      // A failed import goes to the back, never blocking the others.
      remaining.add(entry);
      return preload;
    }
  }
  return undefined;
}

/**
 * THE ONE DOOR TO A CODE-SPLIT VIEW. `React.lazy` keeps a rejected import for the life of the
 * page, so one failed chunk fetch made every later open of that view throw the same failure
 * until a reload. Here the failure renders a sentence with a Try again press rather than the
 * view's crash card, and the door is replaced once that sentence is on screen, so Try again and
 * the next open both ask again. Not sooner: a render landing between the rejection and the
 * catch would read the new door and fetch again before anyone saw the failure. A chunk the server
 * no longer has (the tab outlived an update) says so and offers Reload instead.
 * Every `lazy()` in the app goes through this (`test/lazy-view-retries.test.tsx` holds the census).
 */
// Typed over the component, as `React.lazy` is: inferring props through `ComponentType`'s union fails.
export function lazyView<T extends ComponentType<any>>(
  load: () => Promise<{ default: T }>,
  frame: {
    /** A layout placeholder beside the loading feedback. Null keeps a background effect silent. */
    loading?: ((props: ComponentProps<T>) => ReactNode) | null;
    failed?: (retry: () => void, props: ComponentProps<T>) => ReactNode;
  } = {},
): ((props: ComponentProps<T>) => ReactElement) & { preload: () => Promise<void> } {
  const failed = frame.failed ?? ((retry: () => void) => <LoadFailedPane onRetry={retry} />);
  let ready: T | null = null;
  let pending: Promise<{ default: T }> | null = null;
  // A route can open several doors together. Notify them as soon as the code
  // arrives so React does not throttle a second Suspense reveal for another frame.
  const listeners = new Set<() => void>();
  const subscribe = (notify: () => void) => {
    if (!ready) listeners.add(notify);
    return () => {
      listeners.delete(notify);
    };
  };
  const loaded = () => ready !== null;
  const loadOnce = (): Promise<{ default: T }> =>
    (pending ??= load().then(
      (module) => {
        ready = module.default;
        if (entry) remaining.delete(entry);
        listeners.forEach((notify) => notify());
        listeners.clear();
        return module;
      },
      (cause: unknown) => {
        pending = null;
        throw cause;
      },
    ));
  const open = (remedy: ChunkLoadRemedy | null): Door<T> => {
    const door: Door<T> = {
      failed: false,
      View: lazy(() =>
        loadOnce().catch(async (cause: unknown) => {
          const updated = (await remedy?.replaced(cause)) ?? false;
          door.failed = true;
          // Nobody is waiting on this door (the view closed first), so no render will surface the
          // failure: the next open asks again. A waiting boundary is mounted — the Suspense is inside it.
          if (mounted === 0 && current === door) current = null;
          throw new ViewLoadFailed(cause, updated);
        }),
      ),
    };
    return door;
  };
  let current: Door<T> | null = null;
  let mounted = 0;
  const renew = (): void => {
    if (current?.failed) current = null;
  };
  function LazyView(props: ComponentProps<T>): ReactElement {
    const remedy = useContext(ChunkLoadContext);
    const arrived = useSyncExternalStore(subscribe, loaded, loaded);
    /* The line is back: ask again behind the failure, which stands with its focus until the code is here. */
    useEffect(() => {
      const again = () => void (ready ? undefined : loadOnce().catch(() => undefined));
      return arrived ? undefined : subscribeBrowserNetwork(again, () => undefined);
    }, [arrived]);
    /* `current` is read inside the boundary's render, so a retry renders the replacement. The
       Suspense sits INSIDE the boundary: a retry that suspended at one above it was never
       committed, and the failure after it went past this boundary to the view's crash card. */
    return (
      <LoadBoundary
        arrived={arrived}
        failed={(retry) => failed(retry, props)}
        shown={renew}
        present={(delta) => {
          mounted += delta;
        }}
        render={() => {
          const Ready = ready;
          if (Ready) return <Ready {...props} />;
          current ??= open(remedy);
          const Door = current.View;
          return (
            <Suspense
              fallback={frame.loading === null ? null : <LoadingPane placeholder={frame.loading?.(props)} />}
            >
              <Door {...props} />
            </Suspense>
          );
        }}
      />
    );
  }
  const preload = () => loadOnce().then(() => undefined);
  const entry = typeof WeakRef !== "undefined" ? new WeakRef(preload) : null;
  if (entry) {
    for (const previous of remaining) if (!previous.deref()) remaining.delete(previous);
    remaining.add(entry);
  }
  return Object.assign(LazyView, { preload });
}

type Door<T extends ComponentType<any>> = { failed: boolean; View: LazyExoticComponent<T> };

/** A failed import, told apart from a render throw: only this one is the boundary's to answer. */
export class ViewLoadFailed extends Error {
  /** `updated`: the server no longer has this tab's build, so only a reload helps. */
  constructor(
    readonly reason: unknown,
    readonly updated = false,
  ) {
    super("the view's code did not load");
    this.name = "ViewLoadFailed";
  }
}

type BoundaryProps = {
  /** The code is here after all, brought by another open or a preload: a failure still on screen is over. */
  arrived: boolean;
  render: () => ReactNode;
  failed: (retry: () => void) => ReactNode;
  /** Told once the failure is on screen, which is when the door may be replaced. */
  shown: () => void;
  present: (delta: 1 | -1) => void;
};

/* A render throw that is not a load failure is thrown on, to the view boundary above and its
   crash card; this boundary answers only the fetch it can retry. */
class LoadBoundary extends Component<BoundaryProps, { caught: { error: unknown } | null }> {
  state: { caught: { error: unknown } | null } = { caught: null };

  static getDerivedStateFromError(error: unknown): { caught: { error: unknown } } {
    return { caught: { error } };
  }

  componentDidMount(): void {
    this.props.present(1);
  }
  componentWillUnmount(): void {
    this.props.present(-1);
  }

  componentDidCatch(error: unknown): void {
    reportError(error);
    if (!(error instanceof ViewLoadFailed)) return;
    console.error("[view] code did not load");
    this.props.shown();
  }

  render(): ReactNode {
    const { caught } = this.state;
    if (caught == null) return this.props.render();
    if (!(caught.error instanceof ViewLoadFailed)) throw caught.error;
    if (this.props.arrived) return this.props.render();
    return (
      <BuildReplaced.Provider value={caught.error.updated}>
        {this.props.failed(() => this.setState({ caught: null }))}
      </BuildReplaced.Provider>
    );
  }
}

export interface ChunkLoadRemedy {
  replaced(cause: unknown): Promise<boolean>;
  reload(): void;
}

export const ChunkLoadContext = createContext<ChunkLoadRemedy | null>(null);

const BuildReplaced = createContext(false);

/** The sentence and the press, for any frame a caller puts them in. */
export function LoadFailed({ onRetry }: { onRetry: () => void }): ReactElement {
  const t = useText("viewError");
  const explanationId = useId();
  const remedy = useContext(ChunkLoadContext);
  const reload = useContext(BuildReplaced) && remedy !== null;
  return (
    <div className="view-fail-card" role="alert">
      <p id={explanationId}>{reload ? t("updated") : t("loadFailed")}</p>
      <Button onPress={reload ? () => remedy?.reload() : onRetry} describedBy={explanationId}>
        {reload ? t("action") : t("tryAgain")}
      </Button>
    </div>
  );
}

export function LoadingPane({ placeholder }: { placeholder?: ReactNode }): ReactNode {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), 100);
    return () => clearTimeout(timer);
  }, []);
  const t = useText("viewError");
  const held = useSaidOnArrival(slow);
  if (!slow) return placeholder ?? null;
  return (
    <>
      {placeholder}
      <div className="oh-empty" role="status">
        <p className="oh-text oh-display oh-empty-label" aria-hidden={held || undefined}>
          {t("loading")}
        </p>
      </div>
    </>
  );
}

function LoadFailedPane({ onRetry }: { onRetry: () => void }): ReactElement {
  return (
    <section className="view view-fail">
      <LoadFailed onRetry={onRetry} />
    </section>
  );
}

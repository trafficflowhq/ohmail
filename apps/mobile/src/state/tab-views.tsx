import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { World } from "./world";

type Places = Pick<World, "ohbox" | "reads" | "receipts" | "screener" | "doorbell">;
type Snapshot = Partial<Places> & { people?: World["search"]["people"] };
const TabViews = createContext<World | null>(null);

export function useTabViews(current: World): World {
  return useContext(TabViews) ?? current;
}

/** A mirror revision can arrive between a press and its navigation render. Keep the last
 * materialized lists available until the next revision's selectors run during idle time. */
export function TabViewsProvider({
  world,
  projection,
  scope,
  locale,
  zone,
  children,
}: {
  world: World;
  projection: (Places & Pick<World, "search">) | null;
  scope: unknown;
  locale: string;
  zone: string;
  children: ReactNode;
}) {
  const identity = useMemo(() => ({}), [scope, locale, zone]);
  const [ready, setReady] = useState<{ identity: object; rows: Snapshot } | null>(null);
  useEffect(() => {
    if (!projection) return;
    const tasks = ["ohbox", "screener", "reads", "receipts", "people"] as const;
    let index = 0;
    let active = true;
    let handle: number;
    const next = () => {
      handle = requestIdleCallback(
        () => {
          if (!active) return;
          const key = tasks[index++]!;
          const value = key === "people" ? projection.search.people : projection[key];
          // The Ohbox doorbell reads the same waiting senders as the Screener. Publish them together.
          const doorbell = key === "screener" ? projection.doorbell : undefined;
          setReady((previous) => {
            const rows = previous?.identity === identity ? previous.rows : {};
            if (rows[key] === value && (doorbell === undefined || rows.doorbell === doorbell))
              return previous;
            return { identity, rows: { ...rows, [key]: value, ...(doorbell && { doorbell }) } };
          });
          if (index < tasks.length) next();
        },
        { timeout: 500 },
      );
    };
    next();
    return () => {
      active = false;
      cancelIdleCallback(handle);
    };
  }, [identity, projection]);

  const source = useMemo(() => {
    if (!projection || ready?.identity !== identity) return world;
    const { people, ...places } = ready.rows;
    const properties: PropertyDescriptorMap = {};
    for (const [key, value] of Object.entries(places)) properties[key] = { value };
    // A new search always uses the live engine. Only the landing page's list of people is retained.
    if (people) properties.search = { value: Object.create(world.search, { people: { value: people } }) };
    return Object.create(world, properties) as World;
  }, [world, ready, identity, projection]);
  return <TabViews.Provider value={source}>{children}</TabViews.Provider>;
}

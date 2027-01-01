"use client";

/**
 * THE DEMO FROM THE MAILBOX'S PAGE. The demo's page and its invented mail are a file of their own: `?demo=1` loads it,
 * a mailbox never does. The opening stands from the served document until it is here.
 */
import dynamic from "next/dynamic";
import { loadAgain } from "../../load-again";
import { DemoGate, DemoOpening, useHydrated } from "./DemoGate";
import type { DemoSays } from "./host";

/** Loads the demo's page. A tab that turns into the demo later waits for it as well (`app-logic/session/demo-world.ts`). */
export const loadDemoPage = () => loadAgain(() => import("./DemoShell"));

const onTheWay = () => <DemoGate serverDemo={false} opening={<DemoOpening />} />;
// The options stand written out in each call: the web's compiler reads them there.
const LoadedShell = dynamic(() => loadDemoPage().then((page) => page.DemoShell), { ssr: false, loading: onTheWay });

/** The demo's frame, for an engine that already is the demo's. */
export const DemoFrame = dynamic(() => loadDemoPage().then((page) => page.DemoFrame), { ssr: false, loading: onTheWay });

export function DemoShell({ serverDemo, says }: { serverDemo: boolean; says: DemoSays }) {
  if (!useHydrated()) return <DemoGate serverDemo={serverDemo} opening={<DemoOpening />} />;
  return <LoadedShell serverDemo={serverDemo} says={says} />;
}

"use client";

/**
 * THE DEMO BEFORE IT IS DRAWN: what the server and the first client render show, and what stands while the demo's page
 * loads. It names nothing of the invented mail, so the mailbox's page may carry it.
 */
import { useSyncExternalStore, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Opening } from "@ohmail/ui/base";

const noSubscription = () => () => {};

/** False on the server and in the hydration render, so the markup agrees; true from the next render on. */
export const useHydrated = (): boolean => useSyncExternalStore(noSubscription, () => true, () => false);

export function DemoOpening() {
  const t = useTranslations("viewError");
  return <Opening kind="web" label={t("openingDemo")} />;
}

/**
 * The gate names the demo (`data-demo`) only where the SERVER decided it, from the prop, never from the address: the one
 * sign in the served document that the request was the demo (`?demo=1` reaches this gate through `CloudShell`).
 */
export function DemoGate({ serverDemo, opening }: { serverDemo: boolean; opening?: ReactNode }) {
  return (
    <div className={opening ? undefined : "gate"} aria-busy="true" data-demo={serverDemo ? "" : undefined}>
      {opening}
    </div>
  );
}

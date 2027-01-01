"use client";

import dynamic from "next/dynamic";
import { useEffect, useState, type ComponentProps } from "react";
import { useTranslations } from "next-intl";
import { Button, Opening } from "@ohmail/ui/base";
import { MailboxOpening } from "./MailboxOpening";
import { productStylesReady, setupStylesReady } from "../product-styles-ready";
import { loadAgain } from "../../load-again";

// Let the document paint its opening frame while the mailbox and its styles download.
const opening = () => <MailboxOpening serverFrame immediate />;

function MailboxLoadFailure() {
  const t = useTranslations("appError");
  return (
    <Opening kind="web" label={t("title")} action={
      <Button kind="two" onPress={() => window.location.reload()}>{t("reload")}</Button>
    } />
  );
}

export const ReturningMailbox = dynamic(async () => {
  try {
    const [ready, { CloudShell }] = await Promise.all([
      productStylesReady(),
      loadAgain(() => import("./CloudShell")),
    ]);
    return ready ? CloudShell : MailboxLoadFailure;
  } catch {
    return MailboxLoadFailure;
  }
}, { ssr: false, loading: opening });

export const CloudMailbox = dynamic(async () => {
  const { CloudShell } = await loadAgain(() => import("./CloudShell"));

  // The first-run fragment is visible only in the browser. Keep the shell's opening
  // frame during hydration until the setup overlay can cover the mailbox.
  return function Mailbox(props: ComponentProps<typeof CloudShell>) {
    const [phase, setPhase] = useState(() =>
      !props.demo && typeof window !== "undefined" && /^#\/first-run(?:[/?]|$)/.test(window.location.hash)
        ? "checking" : "ready",
    );
    useEffect(() => {
      if (phase === "checking") setPhase(setupStylesReady() ? "ready" : "failed");
    }, [phase]);
    if (phase === "checking") return opening();
    if (phase === "failed") return <MailboxLoadFailure />;
    return <CloudShell {...props} />;
  };
});

export const WakeMailbox = dynamic(
  () => loadAgain(() => import("./CloudShell").then((module) => module.WakeMailboxEntry)),
);

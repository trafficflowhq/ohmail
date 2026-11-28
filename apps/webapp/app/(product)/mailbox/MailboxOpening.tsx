"use client";

import { useSyncExternalStore } from "react";
import { useTranslations } from "next-intl";
import { Button, Opening, openingReloadDelay } from "@ohmail/ui/base";
import { useBrowserOnline } from "@ohmail/app-logic/session/browser-online";
import { useLoadingGrace } from "@ohmail/app-logic/session/loading-grace";

const noSubscription = () => () => {};

/** The web's quiet opening frame and the way forward when it stays on screen. */
export function MailboxOpening({
  serverFrame = false,
  network = true,
  immediate = false,
}: {
  serverFrame?: boolean;
  network?: boolean;
  immediate?: boolean;
}) {
  const session = useTranslations("session");
  const reload = useTranslations("appError")("reload");
  const online = useBrowserOnline();
  const served = useSyncExternalStore(noSubscription, () => false, () => serverFrame);
  const waiting = useLoadingGrace(!serverFrame);
  const late = useLoadingGrace(!serverFrame, openingReloadDelay);

  if (served) {
    return <Opening kind="web" late immediate={immediate} label={session("opening")} action={<Button kind="two" href="/">{reload}</Button>} />;
  }

  const offerReload = waiting && (late || (network && !online));
  return (
    <Opening
      kind="web"
      label={immediate || waiting ? session("opening") : undefined}
      action={offerReload ? <Button kind="two" onPress={() => window.location.reload()}>{reload}</Button> : undefined}
    />
  );
}

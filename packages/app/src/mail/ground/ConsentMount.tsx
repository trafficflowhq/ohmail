"use client";

/**
 * THE CONSENT ROW'S MOUNT ABOVE THE PANES: the row's one call for a mounted frame, provided to every place
 * (`useConsent()`). It asks the host's consent wire and no other, under the host's scope, and rests where the host
 * answers none: pictures and pixels blocked, nothing bought, no folder shown. The row's resurface hour, with its
 * writer, it hands to the frame's room.
 */
import { adoptNoticeChoices } from "@ohmail/app-logic/notices/browser-channels";
import { useOptionalTheme } from "@ohmail/ui/theme";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ConsentContext, useConsentRow, type ConsentTransport } from "@ohmail/app-logic/consent";
import { useRecordWhileSame } from "@ohmail/app-logic/press/stable-callback";
import { useDerivedVersion, useEngine, useResolvedDemoMode } from "@ohmail/app-logic/engine";
import { useMailState } from "@ohmail/app-logic/mail-state";
import { useFrame, useRoomResurface } from "../../frame/index.js";
import { useText } from "../../text/index.js";
import { NONE, type None } from "../../host/index.js";

export function ConsentMount({ children }: { readonly children: ReactNode }): ReactNode {
  const { host, report } = useFrame();
  const settings = useText("settings");
  const engine = useEngine();
  const derived = useDerivedVersion();
  const { mailboxes: facts } = useMailState();
  /* The browser's own answer, never the flag a page was served with: the row asks a wire. */
  const active = !useResolvedDemoMode();
  const wire = host.wires.consent;
  const foldersStorable = host.capabilities.foldersStorable;
  const suggestionNeedsNetwork = host.capabilities.service !== "ownComputer";
  /* The wire as the row's hook takes it: the host's own verbs, with the one fact the contract says beside them
     (whether folders can be stored is a capability). The one cast: the contract names the wire's answers opaquely. */
  const transport = useMemo(
    (): ConsentTransport | None =>
      wire === NONE
        ? NONE
        : ({ ...wire, foldersStorable, suggestionNeedsNetwork } as unknown as ConsentTransport),
    [wire, foldersStorable, suggestionNeedsNetwork],
  );
  /* The row its readers are handed: the one last answered, kept while no field and no writer of it moved. The hook
     answers a new object at every render of this mount (the mirror's stamp and the mail state move it often); a reader
     renders when the row does. */
  const row = useRecordWhileSame(
    useConsentRow({ engine, derived, facts, active, scope: host.session.scope, transport }),
  );
  /* The account's resurface hour is the row's: the reading column books a return at it, and keeps a new one, through
     the frame's room. In the demo's invented world nothing is kept. */
  useEffect(() => {
    if (row.preferences)
      adoptNoticeChoices(
        host.session.scope,
        row.preferences.values,
        host.device.build.surface === "phone",
        true,
        () => {
          const door = host.device.notifications;
          if (active && door !== NONE && settings.has("notifyClosedBody"))
            void door.reconcile?.(settings("notifyClosedBody"), host.session.scope);
        },
      );
  }, [
    host.session.scope,
    host.device.build.surface,
    host.device.notifications,
    active,
    settings,
    row.preferences,
  ]);
  useSharedAppearance(row.preferences?.values.palette, row.preferences?.values.layout);
  const rejected = row.preferences?.rejected;
  useEffect(() => {
    if (rejected) report(settings("notSaved"));
  }, [rejected, report, settings]);
  useRoomResurface({ stored: row.resurfaceTime, store: active ? row.setResurfaceTime : null });
  return <ConsentContext.Provider value={row}>{children}</ConsentContext.Provider>;
}

export function useSharedAppearance(palette: unknown, layout: unknown) {
  const theme = useOptionalTheme();
  // The provider reads the device pin in its first layout effect. A cached
  // account palette can already be present on the preceding render.
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  useEffect(() => {
    if (
      ready &&
      typeof palette === "string" &&
      theme &&
      !theme.deviceFaceExplicit &&
      !theme.monoFollows &&
      theme.palette !== (palette || null)
    )
      theme.setPalette(palette || null);
    if ((layout === "classic" || layout === "zero") && theme?.layoutEnabled && theme.layout !== layout)
      theme.setLayout(layout);
  }, [ready, theme, theme?.deviceFaceExplicit, palette, layout]);
}

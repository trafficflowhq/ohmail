/**
 * THE CALENDAR'S SETUP: a stage of its own over the app, in the first run's grammar (one sentence, the one thing it
 * needs, one ink button). The step stands in the stage's words (`step`, `way`, `connection`, `again`, `from`), which
 * never hold anything a person typed. Our server's list of ways is read once a mount; a way it does not list, or one
 * this build has no step for, is never drawn and no address reaches its step.
 */
import { useEffect, useRef, useState } from "react";
import { Button, EndDot, Page, Sentence } from "@ohmail/ui/base";
import {
  offeredWays,
  calendarOAuthResultOf,
  isCalendarOAuthProvider,
  stepOf,
  waysSaid,
  writableOf,
  type CalendarWay,
} from "@ohmail/app-logic/calendar/setup";
import { useCalendarInvitation, useFrame } from "../frame/commands.js";
import { useCalendarDevice } from "../calsettings/device.js";
import type { PaneProps } from "../frame/contract.js";
import { NONE } from "../host/index.js";
import { useText } from "../text/index.js";
import { CalendarsStep, DefaultStep, useKeepGoing, WaitStep } from "./AfterSteps.js";
import { useCalendarMirror } from "./mirror.js";
import { SignInStep, type KeptSignIn } from "./SignInStep.js";
import { useSetupPort } from "./use-setup-port.js";
import { WayStep } from "./WayStep.js";

/** What our server lists, read once while the port stands; null until it answers. */
function useWays(port: ReturnType<typeof useSetupPort>): readonly CalendarWay[] | null {
  const [said, setSaid] = useState<{ port: typeof port; ways: readonly CalendarWay[] } | null>(null);
  useEffect(() => {
    if (port === NONE) return;
    let live = true;
    void waysSaid(port).then((ways) => live && setSaid({ port, ways }));
    return () => {
      live = false;
    };
  }, [port]);
  return port === NONE ? [] : said?.port === port ? said.ways : null;
}

function retryStep(
  way: CalendarWay | null,
  connection: string,
  canRenew: boolean,
): Readonly<Record<string, string>> {
  if (!way) return { step: "way" };
  return { step: "signin", way, ...(canRenew ? { again: connection } : {}) };
}

function useSetupNavigation(route: PaneProps["route"]) {
  const { commands, host } = useFrame();
  const device = useCalendarDevice();
  const home = host.capabilities.products === "calendar" ? (device?.settings.opensIn ?? "agenda") : "week";
  const words = route.stage?.words ?? {};
  const fromSettings = words.from === "settings";
  const pending = useCalendarInvitation().current;
  const invitation = pending && pending.id === words.invitation ? pending : null;
  const go = (next: Readonly<Record<string, string>>) =>
    commands.go({
      place: route.place,
      stage: {
        id: "calSetup",
        words: {
          ...next,
          ...(fromSettings && { from: "settings" }),
          ...(invitation && { invitation: invitation.id }),
        },
      },
    });
  const openCalendar = () => {
    if (invitation) {
      commands.go({
        place: "day",
        sub: invitation.ref.day,
        open: invitation.id,
        words: { invitation: invitation.id },
      });
      return;
    }
    commands.go({ place: home });
  };
  const out = () => {
    if (fromSettings && !invitation) commands.go({ place: "calsettings", sub: "calaccounts" });
    else openCalendar();
  };
  return { go, out, openCalendar };
}

export function CalSetupStage({ route }: PaneProps) {
  const { host } = useFrame();
  const { go, out, openCalendar } = useSetupNavigation(route);
  const t = useText("calsetup");
  const port = useSetupPort();
  const mirror = useCalendarMirror();
  const said = useWays(port);
  // The server and user name of the last sign-in taken, so a Try again asks only for the password. Never stored.
  const kept = useRef<KeptSignIn | null>(null);
  const renewing = useRef<{ id: string; version: string } | null>(null);
  const words = route.stage?.words ?? {};
  const offered = port === NONE || said === null ? (port === NONE ? [] : null) : offeredWays(said, port);
  const at = stepOf(words, offered ?? []);
  const result = calendarOAuthResultOf(words.oauth);
  const via = isCalendarOAuthProvider(words.via) ? words.via : undefined;

  const leave = (
    <Button kind="quiet" size="l" onPress={out}>
      {t("leave")}
    </Button>
  );
  const keepGoing = useKeepGoing(mirror?.port ?? null, words.connection ?? null, out);
  const close = <Button kind="quiet" icon="x" label={t("close")} onPress={out} />;
  const back = (to: Readonly<Record<string, string>>) => (
    <Button kind="quiet" icon="back" label={t("back")} onPress={() => go(to)} />
  );

  if (port === NONE || at.step === "way") {
    return (
      <WayStep
        key={via}
        offered={offered}
        via={via}
        leave={leave}
        pick={(way) => go({ step: "signin", way })}
        startOAuth={port === NONE ? undefined : port.startOAuth}
        oauthInBrowser={port !== NONE && port.oauthInBrowser === true}
        status={result}
        microsoftApproval={port === NONE ? undefined : port.microsoftApproval}
        busy={result === "connecting"}
      />
    );
  }
  if (at.step === "signin") {
    const previous = mirror?.connections.find((c) => c.id === at.again);
    return (
      <SignInStep
        key={`${host.session.scope}:${at.way}:${at.again ?? ""}`}
        way={at.way}
        again={at.again}
        server={at.way === "caldav" && previous?.lastSyncedAt ? previous.serverHost : null}
        port={port}
        back={back({ step: "way" })}
        trail={t(`way.${at.way}`)}
        taken={(connection) => {
          renewing.current =
            previous?.status === "reconnect" ? { id: connection, version: previous.updatedAt } : null;
          go({ step: "calendars", way: at.way, connection });
        }}
        kept={kept}
      />
    );
  }
  if (mirror === null) {
    return (
      <Page acts={leave}>
        <Sentence size="xl" level={1}>
          <EndDot kind="ink" product="cal">
            {t("unread")}
          </EndDot>
        </Sentence>
      </Page>
    );
  }
  const step = { connection: at.connection, ...(at.way ? { way: at.way } : {}) };
  // A default calendar is asked only where a new event could go: a read-only account goes straight to the wait.
  const asksDefault =
    port.saveSettings !== "none" && writableOf(mirror.calendars, mirror.connections).length > 0;
  if (at.step === "calendars") {
    return (
      <CalendarsStep
        way={at.way}
        renewing={renewing.current?.id === at.connection ? renewing.current.version : undefined}
        mirror={mirror}
        connection={at.connection}
        port={port}
        close={close}
        keepGoing={keepGoing}
        out={out}
        again={() => go(retryStep(at.way, at.connection, port.signInAgain !== "none"))}
        next={() => go({ ...step, step: asksDefault ? "default" : "wait" })}
      />
    );
  }
  if (at.step === "default" && asksDefault) {
    return (
      <DefaultStep
        mirror={mirror}
        connection={at.connection}
        port={port}
        next={() => go({ ...step, step: "wait" })}
      />
    );
  }
  return <WaitStep mirror={mirror} connection={at.connection} done={openCalendar} />;
}

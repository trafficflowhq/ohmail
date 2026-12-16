"use client";

import { confirmedAccountForScope } from "@ohmail/app/host";
import { useFrame } from "@ohmail/app/frame";
import { HostedScreenerPane, useHostedPreference } from "../../screening/hosted-screener";

export function WebScreenerPane() {
  const { host } = useFrame();
  return confirmedAccountForScope(host) === null ? null : <BrowserScreener />;
}

function BrowserScreener() {
  const { ohbox } = useHostedPreference();
  return <HostedScreenerPane ohbox={ohbox} />;
}

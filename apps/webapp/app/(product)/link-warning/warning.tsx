"use client";

import { useEffect, useState } from "react";
import { askPage, linkWarningFrom } from "@ohmail/letter-body/link-warning";

interface WarningCopy {
  linkAskTitle: string;
  linkAskElsewhere: string;
  linkAskGoes: string;
  linkAskOpen: string;
  linkAskStay: string;
  linkAskGone: string;
}

export function LinkWarning({ copy }: { copy: Readonly<Record<"en" | "de", WarningCopy>> }) {
  const [request, setRequest] = useState<ReturnType<typeof linkWarningFrom>>();
  useEffect(() => {
    const read = () => {
      const next = linkWarningFrom(window.location.hash);
      document.title = copy[next.lang].linkAskTitle;
      setRequest(next);
    };
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, [copy]);
  if (!request) return null;
  const { url, lang } = request;
  const t = copy[lang];
  if (url === null)
    return (
      <main lang={lang} className="gate">
        <p className="gate-card">{t.linkAskGone}</p>
      </main>
    );
  const doc = askPage(
    url,
    {
      lang,
      title: t.linkAskTitle,
      elsewhere: t.linkAskElsewhere,
      goes: (host) => t.linkAskGoes.replace("{host}", host),
      open: (host) => t.linkAskOpen.replace("{host}", host),
      stay: t.linkAskStay,
    },
    "_top",
  );
  return (
    <iframe
      title={t.linkAskTitle}
      srcDoc={doc}
      sandbox="allow-top-navigation-by-user-activation"
      referrerPolicy="no-referrer"
      style={{ display: "block", border: 0, width: "100%", height: "100dvh" }}
    />
  );
}

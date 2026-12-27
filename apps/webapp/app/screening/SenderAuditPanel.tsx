"use client";

import { useEffect, useRef } from "react";
import { useTimeZone, useTranslations } from "next-intl";
import { useFocusFollows } from "@ohmail/app-logic/keys/focus-follows";
import { dayValueIn, letterStampInstant } from "@ohmail/app-logic/reader";
import { Button, useOpenLayer } from "@ohmail/ui/base";
import { ContactCardHeader } from "@ohmail/ui/mail";
import { drawsNoWords } from "@ohmail/client-engine";
import type { EngineMessage } from "@ohmail/wire";
import { placeLabel } from "../shell/format";
import "../shell/sender-sheet.css";

/** The day a history row shows: a full instant with an offset names its day where the reader is; a date-only, invalid or unconvertible value keeps the stored digits. */
function dayOf(raw: string, zone: string): string {
  if (!/(?:Z|[+-]\d{2}:?\d{2})$/.test(raw)) return raw.slice(0, 10);
  const at = new Date(raw);
  if (!Number.isFinite(at.getTime())) return raw.slice(0, 10);
  try {
    return dayValueIn(raw, zone);
  } catch {
    return raw.slice(0, 10);
  }
}

/** The instant a row dates by: the header while it is at or before the arrival, else the arrival. */
function stampOf(message: EngineMessage): string | null {
  return letterStampInstant(message);
}

export interface SenderAuditState {
  title: string;
  name?: string;
  domain: boolean;
  rows: readonly EngineMessage[];
}

export function SenderAuditPanel({ state, onClose, onBack }: {
  state: SenderAuditState;
  onClose: () => void;
  onBack?: () => void;
}) {
  const t = useTranslations("screening");
  const zone = useTimeZone() ?? "UTC";
  const closeRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => { closeRef.current?.focus(); }, []);
  // Escape closes one level: back to the card that opened the history, or out if there is none.
  useFocusFollows(panelRef, { onEscape: () => (onBack ?? onClose)() });
  useOpenLayer(true, onBack ?? onClose);

  return (
    <>
      <div className="sa-bg" onClick={onClose} />
      <div className="sa" ref={panelRef} role="dialog" aria-modal="true" aria-label={t("auditAria", { subject: state.title })}>
        <ContactCardHeader
          heading
          title={state.domain ? t("auditTitleDomain", { domain: state.title }) : (state.name != null && !drawsNoWords(state.name) ? state.name : state.title)}
          note={t("scopeCountOne", { count: state.rows.length })}
          lead={
            <Button ref={closeRef} icon="back" kind="quiet" size="s"
              label={t(onBack ? "cardBack" : "auditClose")} onPress={onBack ?? onClose} />
          }
        />

        {state.rows.length === 0 ? (
          <p className="sa-empty">{t("auditEmpty")}</p>
        ) : (
          <ul className="sa-list">
            {state.rows.map((message) => {
              const stamp = stampOf(message);
              return (
                <li key={message.id}>
                  <div className="sa-line"><b>{message.subject != null && !drawsNoWords(message.subject) ? message.subject : t("auditNoSubject")}</b></div>
                  <div className="sa-meta">
                    {stamp
                      ? t("auditPlaceWhen", { place: placeLabel(message.folder), when: dayOf(stamp, zone) })
                      : placeLabel(message.folder)}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </>
  );
}

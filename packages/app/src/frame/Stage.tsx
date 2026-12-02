/** THE STAGE: one body over the whole app. While it stands, the frame behind it is inert. */
import { useContext, type ReactNode } from "react";
import { portalRenderer } from "@ohmail/ui/portal-renderer";
import type { StageProps } from "./contract.js";
import { FrameContext } from "./commands.js";
import { LanguageSwitch } from "../language-switch.js";

/* What a stage opens (its questions, the second factor) is drawn inside it: the stage already stands over the whole
   window, and a layer drawn in the body would stand under it. */
const inPlace = (content: ReactNode): ReactNode => content;

export function Stage({ open, label, children }: StageProps) {
  const language = useContext(FrameContext)?.api.host.device.language ?? null;
  if (!open) return null;
  const hasLanguage = language !== null && language !== "none" && language.setLocale !== undefined;
  return (
    <div
      className="fr-stage"
      role="dialog"
      aria-modal="true"
      aria-label={label}
      style={hasLanguage ? { display: "grid", gridTemplateRows: "minmax(0, 1fr) auto" } : undefined}
    >
      <div style={hasLanguage ? { minHeight: 0, overflow: "auto" } : undefined}>
        <portalRenderer.Provider value={inPlace}>{children}</portalRenderer.Provider>
      </div>
      {hasLanguage ? (
        <div style={{ justifySelf: "center", marginBottom: "var(--s4)" }}>
          <LanguageSwitch language={language} />
        </div>
      ) : null}
    </div>
  );
}

/** THE STAGE: one body over the whole app. While it stands, the frame behind it is inert. */
import { useContext, type ReactNode } from "react";
import { PageCorner } from "@ohmail/ui/base";
import { portalRenderer } from "@ohmail/ui/portal-renderer";
import type { StageProps } from "./contract.js";
import { FrameContext } from "./commands.js";
import { LanguageSwitch } from "../text/language-switch.js";

/* What a stage opens (its questions, the second factor) is drawn inside it: the stage already stands over the whole
   window, and a layer drawn in the body would stand under it. */
const inPlace = (content: ReactNode): ReactNode => content;

export function Stage({ open, label, showLanguage = false, children }: StageProps) {
  const language = useContext(FrameContext)?.api.host.device.language ?? null;
  if (!open) return null;
  const hasLanguage =
    showLanguage && language !== null && language !== "none" && language.setLocale !== undefined;
  return (
    <div className="fr-stage" role="dialog" aria-modal="true" aria-label={label}>
      {/* The first setup's language choice stands in each step's own top line, at its end (`PageCorner`). */}
      <PageCorner.Provider
        value={
          hasLanguage ? (
            <div className="fr-language-switch">
              <LanguageSwitch language={language} />
            </div>
          ) : null
        }
      >
        <portalRenderer.Provider value={inPlace}>{children}</portalRenderer.Provider>
      </PageCorner.Provider>
    </div>
  );
}

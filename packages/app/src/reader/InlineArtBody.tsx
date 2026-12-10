import type { EngineMessage } from "@ohmail/wire";
import { StreamArt } from "@ohmail/ui";

/** Some fixture letters carry their own illustration and its position in the text. */
export function inlineArtBody(text: string, art: EngineMessage["art"]) {
  if (!art) return null;
  const marker = "[[img]]";
  const position = text.indexOf(marker);
  if (position < 0) return null;
  return (
    <div className="oh-message-body">
      {text.slice(0, position).trimEnd()}
      {art.svg ? (
        <StreamArt ariaLabel={art.ariaLabel} caption={art.caption}>
          <img
            alt=""
            src={`data:image/svg+xml,${encodeURIComponent(art.svg)}`}
            style={{ display: "block", width: "100%", height: "auto", borderRadius: "var(--r-card)" }}
          />
        </StreamArt>
      ) : null}
      {text.slice(position + marker.length).trimStart()}
    </div>
  );
}

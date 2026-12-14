import type { EngineMessage } from "@ohmail/wire";
import "./inline-art.css";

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
        <figure className="rd-inline-art" role="img" aria-label={art.ariaLabel}>
          <img className="rd-art-image" alt="" src={`data:image/svg+xml,${encodeURIComponent(art.svg)}`} />
          {art.caption ? <figcaption className="rd-art-caption">{art.caption}</figcaption> : null}
        </figure>
      ) : null}
      {text.slice(position + marker.length).trimStart()}
    </div>
  );
}

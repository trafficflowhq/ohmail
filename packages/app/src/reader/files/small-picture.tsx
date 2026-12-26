/**
 * A PHOTO'S SMALL LOOK AT ITSELF, in the square of its tile. It is drawn once, as one still frame, from the picture this
 * device already holds: nothing is fetched for it, the file itself stays as it is, and the square keeps the file's
 * letters until the picture is there and where it cannot be drawn. A picture that cannot be drawn is no failed file.
 */
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

/** Twice the square, for a dense screen. */
const WIDE = 96;
const HIGH = 86;
/** Past this a picture is not drawn unasked: decoded it takes four bytes a pixel. */
const PIXELS_MAX = 16_000_000;

/** Fill the canvas with the middle of the picture, as the square shows it. */
function draw(canvas: HTMLCanvasElement | null, picture: HTMLImageElement): void {
  const pen = canvas?.getContext("2d");
  if (!pen) return;
  const { naturalWidth: w, naturalHeight: h } = picture;
  const scale = Math.max(WIDE / w, HIGH / h);
  pen.imageSmoothingQuality = "high";
  pen.clearRect(0, 0, WIDE, HIGH);
  pen.drawImage(picture, (WIDE - w * scale) / 2, (HIGH - h * scale) / 2, w * scale, h * scale);
}

function SmallPicture({ picture }: { readonly picture: HTMLImageElement }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => draw(canvas.current, picture), [picture]);
  return <canvas ref={canvas} width={WIDE} height={HIGH} aria-hidden="true" />;
}

/** `look` for the tile once it can be drawn; `source` loads it, out of sight, and stands beside the tile. */
export function useSmallPicture(url: string | null): { look: ReactNode | undefined; source: ReactNode } {
  const [shown, setShown] = useState<{ url: string; picture: HTMLImageElement } | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const loaded = (at: string, picture: HTMLImageElement): void => {
    const pixels = picture.naturalWidth * picture.naturalHeight;
    if (pixels > 0 && pixels <= PIXELS_MAX) setShown({ url: at, picture });
    else setRefused(at);
  };
  if (url === null) return { look: undefined, source: null };
  const picture = refused === url ? undefined : shown?.picture;
  return {
    /* The picture shown before stays until the new one is there. */
    look: picture ? <SmallPicture picture={picture} /> : undefined,
    source:
      shown?.url === url || refused === url ? null : (
        <img
          key={url}
          src={url}
          alt=""
          hidden
          decoding="async"
          onLoad={(event) => loaded(url, event.currentTarget)}
          onError={() => setRefused(url)}
        />
      ),
  };
}

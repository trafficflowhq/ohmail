/** Draw a smaller raster on screen only. The image itself still owns its intrinsic size,
 * native Save and Open actions and full-resolution print. Never resolve a URL here. */
export const SCREEN_PICTURES = `@media screen {
  img[data-ohmail-screen] {
    object-position: -100000px -100000px !important;
    background-image: var(--ohmail-picture) !important;
    background-size: 100% 100% !important;
    background-origin: content-box !important;
    background-repeat: no-repeat !important;
  }
}`;

const MAX_BYTES = 8 * 1024 * 1024;
const MAX_PIXELS = 16_000_000;

/** The bytes of a data: picture, decoded in chunks that yield; null keeps the original. */
export async function dataPicture(src: string): Promise<Blob | null> {
  if (src.length > MAX_BYTES * 4 / 3 + 32) return null;
  const header = /^data:(image\/(?:jpeg|png|webp));base64,/i.exec(src);
  if (!header) return null;
  // A sender's base64 may be wrapped in lines; chunks must start on quartet boundaries, so the
  // whitespace goes first. Anything else outside the alphabet keeps the original picture.
  const body = src.slice(header[0].length).replace(/[\t\n\f\r ]+/g, "");
  if (/[^A-Za-z0-9+/=]/.test(body)) return null;
  const native = (Uint8Array as { fromBase64?: (text: string) => Uint8Array<ArrayBuffer> }).fromBase64;
  const parts: BlobPart[] = [];
  const chunk = 256 * 1024;
  for (let pos = 0; pos < body.length; pos += chunk) {
    if (parts.length) await new Promise<void>((done) => setTimeout(done, 0));
    const part = body.slice(pos, pos + chunk);
    if (native) {
      parts.push(native(part));
      continue;
    }
    const raw = atob(part);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    parts.push(bytes);
  }
  return new Blob(parts, { type: header[1]! });
}

async function raster(src: string, attachment?: Blob): Promise<Blob | null> {
  let blob = attachment;
  if (!blob) {
    const decoded = await dataPicture(src);
    if (!decoded) return null;
    blob = decoded;
  }
  if (blob.size > MAX_BYTES) return null;
  // Check the container too. A mislabeled animation must never become a still.
  // An animation control chunk must precede the first PNG image data.
  // Leave unusual files with a longer preamble alone.
  const bytes = new Uint8Array(await blob.slice(0, blob.type === "image/png" ? 65536 : 24).arrayBuffer());
  const tag = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));
  if (blob.type === "image/jpeg" && bytes[0] === 255 && bytes[1] === 216) return blob;
  if (blob.type === "image/webp" && tag(0) === "RIFF" && tag(8) === "WEBP") {
    // The extended header stores the animation flag in bit one.
    if (!tag(12).endsWith("X") || !(bytes[20]! & 2)) return blob;
  }
  if (blob.type === "image/png" && tag(1) === "PNG\r") {
    const view = new DataView(bytes.buffer);
    for (let pos = 8; pos + 12 <= bytes.length; pos += 12 + view.getUint32(pos)) {
      if (tag(pos + 4) === "acTL") return null;
      if (tag(pos + 4) === "IDAT") return blob;
    }
  }
  return null;
}

async function resize(src: string, attachment: Blob | undefined, width: number, height: number) {
  const blob = await raster(src, attachment);
  if (!blob) return null;
  const bitmap = await createImageBitmap(blob, { resizeWidth: width, resizeHeight: height, resizeQuality: "high" });
  const canvas = document.createElement("canvas");
  try {
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(bitmap, 0, 0, width, height);
    const result = await new Promise<Blob | null>((done) => canvas.toBlob(done, blob.type, 0.92));
    return result?.type === blob.type && result.size <= MAX_BYTES ? result : null;
  } finally {
    bitmap.close();
    canvas.width = 0;
  }
}

// Serialize decodes across letters. A closed or busy reader drops queued work.
let tail = Promise.resolve();
let outstanding = 0;
const TIMEOUT = 3000;

function schedule(work: () => Promise<Blob | null>) {
  if (outstanding >= 64) return Promise.resolve(null);
  outstanding++;
  const result = tail.then(work).catch(() => null);
  tail = result.then(() => { outstanding--; });
  return result;
}

/** One cache per mounted letter. Source changes include late pipe and hosted proxy replies. */
export function displayPictures(root: Element, attachment: (src: string) => Blob | undefined) {
  if (typeof createImageBitmap !== "function" || typeof ResizeObserver !== "function") return;
  const images = Array.from(root.querySelectorAll("img"));
  if (!images.length) return;
  type Copy = { key: string; src: string; width: number; users: number; ready: Promise<string | null> };
  const cache = new Map<string, Copy>();
  const current = new Map<HTMLImageElement, Copy>();
  const viewport = window.visualViewport;
  const show = (img: HTMLImageElement) => {
    img.toggleAttribute("data-ohmail-screen", (viewport?.scale ?? 1) <= 1 && !!img.style.getPropertyValue("--ohmail-picture"));
  };
  // Avoid painting full rasters below the fold, but never make a visible
  // picture wait in the resize queue. The original can draw until then.
  const queued = typeof IntersectionObserver === "function" ? new IntersectionObserver((entries) => {
    for (const entry of entries) {
      const img = entry.target as HTMLImageElement;
      if (!current.has(img) || img.style.getPropertyValue("--ohmail-picture").startsWith("url(")) continue;
      img.style.setProperty("--ohmail-picture", entry.isIntersecting ? "" : "none");
      show(img);
    }
  }) : null;
  const clear = (img: HTMLImageElement) => {
    const copy = current.get(img);
    if (!copy) return;
    queued?.unobserve(img);
    current.delete(img);
    if (--copy.users === 0) {
      cache.delete(copy.key);
      void copy.ready.then((url) => { if (url) URL.revokeObjectURL(url); });
    }
    img.removeAttribute("data-ohmail-screen");
    img.style.removeProperty("--ohmail-picture");
  };
  // A fixed-size placeholder need not resize when the proxy replies. WebKit does
  // not run load listeners inside the scriptless frame.
  const waiting = new Map<HTMLImageElement, number>();
  let pending = 0;
  const poll = () => {
    pending = 0;
    for (const [img, until] of waiting) {
      if (performance.now() >= until) waiting.delete(img);
      else if (img.complete) {
        waiting.delete(img);
        update(img);
      }
    }
    if (waiting.size) pending = requestAnimationFrame(poll);
  };
  const update = (img: HTMLImageElement) => {
    const src = img.getAttribute("src") ?? "";
    if (img.loading !== "lazy" && !img.complete && !waiting.has(img) && /^(?:data:image\/|blob:)/.test(src)) {
      waiting.set(img, performance.now() + TIMEOUT);
      if (!pending) pending = requestAnimationFrame(poll);
    }
    if (!img.complete || !img.naturalWidth || !img.naturalHeight) {
      clear(img);
      return;
    }
    const width = img.naturalWidth;
    const height = img.naturalHeight;
    const room = Math.min(root.clientWidth, img.clientWidth);
    const scale = Math.min(1, Math.ceil(room * window.devicePixelRatio) / width, 4096 / height);
    const w = Math.max(1, Math.round(width * scale));
    const h = Math.max(1, Math.round(height * scale));
    // A sender may change object-fit later; a screen copy is only right while the fit is fill.
    const fills = () => getComputedStyle(img).objectFit === "fill";
    const prior = current.get(img);
    if (prior && prior.src === src && prior.width >= w) {
      if (!fills()) clear(img);
      return;
    }
    clear(img);
    if (!room || scale >= 1 || width * height > MAX_PIXELS || w * h > 4_000_000) return;
    const blob = src.startsWith("blob:") ? attachment(src) : undefined;
    if (!blob && !/^data:image\/(?:jpeg|png|webp);base64,/i.test(src)) return;
    const style = getComputedStyle(img);
    if (style.backgroundImage !== "none" || !fills()) return;
    const key = `${w}x${h}:${src}`;
    let copy = cache.get(key);
    if (!copy) {
      if (cache.size >= 64) return;
      const until = performance.now() + TIMEOUT;
      const needed = () => cache.get(key) === copy && performance.now() < until;
      const ready = schedule(async () => needed() ? resize(src, blob, w, h) : null)
        .then((bytes) => bytes && needed() ? URL.createObjectURL(bytes) : null)
        .catch(() => null);
      copy = { key, src, width: w, users: 0, ready };
      cache.set(key, copy);
    }
    copy.users++;
    current.set(img, copy);
    queued?.observe(img);
    void copy.ready.then((result) => {
      if (current.get(img) !== copy || img.getAttribute("src") !== src) return;
      if (!result) return clear(img);
      queued?.unobserve(img);
      img.style.setProperty("--ohmail-picture", `url("${result}")`);
      show(img);
    });
  };
  const refresh = () => images.forEach(update);
  // One finished picture must not rescan the whole letter. The receiver keeps it working
  // when the picture lives in a sandboxed frame's own document.
  function loaded(this: HTMLImageElement) {
    update(this);
  }
  let timer: ReturnType<typeof setTimeout>;
  const settle = () => {
    clearTimeout(timer);
    timer = setTimeout(refresh, 150);
  };
  // Pinch zoom magnifies the layout without changing the device pixel ratio.
  const zoom = () => current.forEach((_, img) => show(img));
  const observer = new ResizeObserver(settle);
  const changes = new MutationObserver((records) => {
    for (const record of records) update(record.target as HTMLImageElement);
  });
  observer.observe(root);
  for (const img of images) {
    // Prose pictures load lazily, possibly long after the letter opens.
    if (img.loading === "lazy") img.addEventListener("load", loaded);
    observer.observe(img);
    changes.observe(img, { attributes: true, attributeFilter: ["src"] });
    update(img);
  }
  window.addEventListener("resize", settle);
  viewport?.addEventListener("resize", zoom);
  return () => {
    clearTimeout(timer);
    cancelAnimationFrame(pending);
    observer.disconnect();
    queued?.disconnect();
    changes.disconnect();
    window.removeEventListener("resize", settle);
    viewport?.removeEventListener("resize", zoom);
    for (const img of images) {
      img.removeEventListener("load", loaded);
      clear(img);
    }
  };
}

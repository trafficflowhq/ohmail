import { parseCssColor } from "@ohmail/client-engine/letter-layout";

// WebKit can lose the entire filtered layer on repaint near 4096 squared device pixels.
// Leave room for rounding and the edges of the layer.
const FILTER_AREA = 15 * 1024 * 1024;
const restore = new WeakMap<Document, { width: number; reset: () => void }>();

// invert followed by a half-turn of hue adds the same offset to each channel.
function palette(doc: Document) {
  const cache = new Map<string, string>();
  let pixel: CanvasRenderingContext2D | null = null;
  return function inverted(value: string): string | null {
    if (cache.has(value)) return cache.get(value)!;
    let c = parseCssColor(value);
    // Ask the browser for the sRGB channels of modern computed colours.
    if (!c && value) {
      if (!pixel) {
        const canvas = doc.createElement("canvas");
        canvas.width = canvas.height = 1;
        pixel = canvas.getContext("2d", { willReadFrequently: true });
      }
      if (pixel) {
        pixel.clearRect(0, 0, 1, 1);
        pixel.fillStyle = "transparent";
        pixel.fillStyle = value;
        pixel.fillRect(0, 0, 1, 1);
        const data = pixel.getImageData(0, 0, 1, 1).data;
        c = { r: data[0]!, g: data[1]!, b: data[2]!, a: data[3]! / 255 };
      }
    }
    if (!c || !c.a) return null;
    const shift = 255 - 2 * (0.213 * c.r + 0.715 * c.g + 0.072 * c.b);
    const next = `rgba(${c.r + shift},${c.g + shift},${c.b + shift},${c.a})`;
    cache.set(value, next);
    return next;
  };
}

// Large pixel bursts can advance several screens before WebKitGTK paints another tile.
// Keep ordinary wheel, horizontal scroll and zoom native. Drain a burst a half-screen
// per paint, clipping its destination at the same ends as the native scroller.
function paceBursts(frame: HTMLIFrameElement, port: Element) {
  let pending = 0;
  let animation = 0;
  // The top the queued distance was measured at; any other top means someone else scrolled.
  let anchored = port.scrollTop;
  // A remaining distance only helps if it fits the range the port can show right now:
  // between -top and max-top, with max never below zero.
  function clip(distance: number, top: number, max: number) {
    return Math.max(-top, Math.min(max - top, distance));
  }
  function advance() {
    animation = 0;
    if (!frame.isConnected || !port.clientHeight || port.scrollTop !== anchored) {
      pending = 0;
      return;
    }
    const max = Math.max(0, port.scrollHeight - port.clientHeight);
    pending = clip(pending, port.scrollTop, max);
    if (!pending) return;
    const limit = Math.ceil(port.clientHeight / 2);
    const step = Math.min(limit, Math.max(-limit, pending));
    port.scrollTop += step;
    anchored = port.scrollTop;
    pending -= step;
    if (pending) animation = requestAnimationFrame(advance);
  }
  function wheel(event: Event) {
    if (event.target !== frame || !(event instanceof WheelEvent)) return;
    if (
      event.defaultPrevented ||
      !event.cancelable ||
      event.deltaMode !== WheelEvent.DOM_DELTA_PIXEL ||
      event.ctrlKey ||
      event.shiftKey ||
      event.metaKey ||
      event.altKey ||
      event.deltaX ||
      (!animation && Math.abs(event.deltaY) <= 200)
    )
      return;
    const top = port.scrollTop;
    if (top !== anchored) pending = 0;
    anchored = top;
    const max = Math.max(0, port.scrollHeight - port.clientHeight);
    pending = clip(pending, top, max);
    pending = clip(pending + event.deltaY, top, max);
    if (!pending && !animation) return;
    event.preventDefault();
    if (!animation) animation = requestAnimationFrame(advance);
  }
  // WebKitGTK only makes these events cancelable with a listener on the scroll port.
  port.addEventListener("wheel", wheel, { passive: false });
  return () => {
    port.removeEventListener("wheel", wheel);
    cancelAnimationFrame(animation);
  };
}

export function releaseDarkPaint(doc: Document): void {
  restore.get(doc)?.reset();
}

export function fitDarkPaint(doc: Document, scrollAncestors: (frame: Element) => Element[]): void {
  const frame = doc.defaultView?.frameElement as HTMLIFrameElement | null;
  if (!frame?.ownerDocument.documentElement.hasAttribute("data-webkit-gtk")) return;
  const root = doc.documentElement;
  const view = doc.defaultView;
  if (!view || !doc.body) return;
  const body = doc.body;
  const ratio = view.devicePixelRatio;
  const large =
    root.hasAttribute("data-ohmail-dark") &&
    Math.max(body.offsetWidth, body.scrollWidth) *
      Math.max(body.offsetHeight, body.scrollHeight) *
      ratio *
      ratio >=
      FILTER_AREA;
  if (!large) {
    releaseDarkPaint(doc);
    return;
  }
  const width = root.clientWidth;
  if (restore.get(doc)?.width === width) return;
  releaseDarkPaint(doc);
  const inverted = palette(doc);
  const pictures = new Set<Element>();

  // Read the original palette in one pass before changing inherited colours.
  const writes: Array<() => void> = [];
  const undo: Array<() => void> = [];
  for (const el of [body, ...body.querySelectorAll<HTMLElement>("*:not(img)")]) {
    if (el.parentElement && pictures.has(el.parentElement)) {
      pictures.add(el);
      continue;
    }
    const computed = view.getComputedStyle(el);
    const paint = (name: string, next = inverted(computed.getPropertyValue(name))) => {
      if (!next) return;
      const { style } = el;
      const old = style.getPropertyValue(name);
      const priority = style.getPropertyPriority(name);
      writes.push(() => style.setProperty(name, next, "important"));
      undo.push(() => style.setProperty(name, old, priority));
    };
    // Keep the sender's whole palette over pictures and gradients. Pin inherited
    // ink at the boundary before recolouring its ancestors.
    const fill = computed.webkitTextFillColor;
    if (computed.backgroundImage !== "none") {
      pictures.add(el);
      paint("color", computed.color);
      paint("-webkit-text-fill-color", fill === computed.color ? "currentColor" : fill);
      continue;
    }
    paint("color");
    if (fill !== computed.color) paint("-webkit-text-fill-color");
    if (computed.outlineStyle !== "none") paint("outline-color");
    for (const name of ["box-shadow", "text-shadow"]) {
      const shadow = computed.getPropertyValue(name);
      if (shadow !== "none")
        paint(
          name,
          shadow.replace(
            /(?:rgba?|oklch|oklab|lab|lch|color)\([^)]*\)/g,
            (value) => inverted(value) ?? value,
          ),
        );
    }
    paint("background-color");
    for (const side of ["top", "right", "bottom", "left"]) {
      const border = `border-${side}`;
      if (computed.getPropertyValue(`${border}-width`) === "0px") continue;
      // The browser shades legacy table edges after resolving their colour.
      const edge = computed.getPropertyValue(`${border}-style`);
      if ((edge === "inset" || edge === "outset") && el.closest("table[border]")) {
        paint(`${border}-style`, "solid");
        paint(`${border}-color`, "#3c3c3c");
      } else paint(`${border}-color`);
    }
  }
  root.setAttribute("data-ohmail-flat", "");
  for (const apply of writes) apply();
  const port = scrollAncestors(frame)[0];
  const stop = port && paceBursts(frame, port);
  restore.set(doc, {
    width,
    reset() {
      stop?.();
      for (const reset of undo) reset();
      root.removeAttribute("data-ohmail-flat");
      restore.delete(doc);
    },
  });
}

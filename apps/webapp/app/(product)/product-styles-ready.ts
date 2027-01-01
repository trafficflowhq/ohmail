let ready: Promise<boolean> | undefined;
let fail: (() => void) | undefined;

function isProductStylesheet(link: unknown): link is HTMLLinkElement {
  return link instanceof HTMLLinkElement && link.rel === "stylesheet" && Boolean(link.href) &&
    new URL(link.href).pathname.startsWith("/_next/static/css/");
}

export function failProductStyles() {
  fail?.();
}

function canvasReady() {
  const canvas = getComputedStyle(document.body);
  return Boolean(canvas.getPropertyValue("--mailbox-layout-loaded") &&
    canvas.getPropertyValue("--font-ui") && canvas.boxSizing === "border-box");
}

// Setup uses server-linked styles. A failed link may already have fired its error before
// hydration and still have a sheet. Check the applied overlay rule after the shell import.
export function setupStylesReady() {
  const stage = document.createElement("div");
  stage.className = "fr-stage";
  document.body.append(stage);
  const placed = getComputedStyle(stage).position === "absolute";
  stage.remove();
  return placed && canvasReady();
}

/** The browser reports applied sheets separately from Next resolving their module imports. */
export function productStylesReady() {
  return ready ??= new Promise<boolean>((resolve) => {
    function finish(loaded: boolean) {
      document.removeEventListener("load", check, true);
      document.removeEventListener("error", failed, true);
      fail = undefined;
      resolve(loaded);
    }

    function check() {
      if (!canvasReady()) return;
      const links = Array.from(document.querySelectorAll('link[rel="stylesheet"]'));
      if (links.some((link) => isProductStylesheet(link) && !link.sheet)) return;
      finish(true);
    }

    function failed(event: Event) {
      // One marked so is asked for again (`chunk-styles`): only its last failure ends the wait.
      if (isProductStylesheet(event.target) && event.target.dataset.again === undefined) finish(false);
    }

    fail = () => finish(false);
    document.addEventListener("load", check, true);
    document.addEventListener("error", failed, true);
    check();
  });
}

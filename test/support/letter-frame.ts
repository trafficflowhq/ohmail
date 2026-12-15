import { onTestFinished } from "vitest";

/** jsdom creates a blank document for srcdoc. Populate it before the frame's load handler runs. */
export function loadLetterFrames(): void {
  const loaded = new WeakSet<HTMLIFrameElement>();
  const observer = new MutationObserver(() => {
    for (const frame of document.querySelectorAll<HTMLIFrameElement>("iframe.mb-frame")) {
      if (loaded.has(frame) || !frame.contentDocument) continue;
      loaded.add(frame);
      const page = new DOMParser().parseFromString(frame.srcdoc, "text/html");
      frame.contentDocument.body.replaceWith(page.body);
      frame.dispatchEvent(new Event("load"));
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });
  onTestFinished(() => observer.disconnect());
}

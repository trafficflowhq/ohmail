/* @reads: apps/mobile/src/ui/MailBodyFrame.tsx apps/mobile/src/ui/MessageReader.tsx patches/react-native-webview@13.16.1.patch
   Read by a path built at runtime, so no landing pass selects this file when those sources move —
   the shape `reads-list.mjs` exists for. The native half is read as source: no device runs here. */
/**
 * THE MESSAGE FRAME IS AS TALL AS ITS DOCUMENT (`src/mail/frame-height.ts`). Measured on an AVD before
 * this: the frame was a 593 dp box with its own scroller, and no drag that started on the message ever
 * moved the reader. The height rules are pure; the wiring and the native report are read as source.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolvedFrom, unpatchedIn, versionOf } from "./helpers/installed-copies";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const PATCH = read("../../../patches/react-native-webview@13.16.1.patch");
const APP = fileURLToPath(new URL("..", import.meta.url));
/** Code lines only: a docblock may name what the code no longer does. */
const code = (src: string): string => src.split("\n").filter((l) => {
  const t = l.trimStart();
  return !t.startsWith("*") && !t.startsWith("//") && !t.startsWith("/*");
}).join("\n");
const W = 411;
/** Readings in order, each made at the frame's own height then, from the seed (or `from`). */

/**
 * The component's effects, on a fake clock: the state commits, the settle is armed from the settle key
 * exactly as `MailBodyFrame` keys it, and the unanswered bound from the load end. `blank` is the height
 * the frame and spacer occupy below the document's true end.
 */








describe("the native half reports the DOCUMENT's height", () => {
  const added = PATCH.split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++")).join("\n");

  it("is applied to the copy the phone build resolves, the version the patch is named for", () => {
    const copy = resolvedFrom(APP, "react-native-webview");
    expect(versionOf(copy)).toBe("13.16.1");
    expect(unpatchedIn(copy, PATCH), copy).toEqual([]);
  });

  it("Android: getContentHeight on the draw that changes it, never the scroll range, and again after a resize", () => {
    expect(added).toContain('private static final String DOCUMENT_HEIGHT_TAG = "ohmail-webview-document-height";');
    expect(added).toContain("int css = getContentHeight();");
    expect(added).toContain("protected void onDraw(android.graphics.Canvas canvas)");
    expect(added).toContain("reportedDocumentHeight = -1;");
    // The dex guard's literal must survive code shrinking: release builds strip Log.v and Log.d (proguard-rules.pro).
    expect(added).toContain("android.util.Log.w(DOCUMENT_HEIGHT_TAG,");
    expect(added).not.toMatch(/Log\.[vd]\(DOCUMENT_HEIGHT_TAG/);
    // The scroll range reads about twice the document mid-resize: the frame oscillated on it.
    expect(PATCH).toMatch(/^-\s+this\.computeVerticalScrollRange\(\),$/m);
    expect(PATCH).toMatch(/^\+\s+documentHeightPx\(\),$/m);
  });

  it("iOS: the scroll view's contentSize is observed, reported scrolling or not, and the observer removed", () => {
    expect(added).toContain('[_webView.scrollView addObserver:self forKeyPath:@"contentSize" options:NSKeyValueObservingOptionNew context:(__bridge void *)RNCWebViewDocumentHeightContext];');
    expect(added).toContain('[_webView.scrollView removeObserver:self forKeyPath:@"contentSize" context:(__bridge void *)RNCWebViewDocumentHeightContext];');
    expect(added).toContain("[self reportScroll:_webView.scrollView];");
    // The literal a Pods build guard reads: the observer's own KVO context, so it is used, not decoration.
    expect(added).toContain('static NSString *const RNCWebViewDocumentHeightContext = @"ohmail-webview-document-height-ios";');
    expect(added).toContain("} else if (context == (__bridge void *)RNCWebViewDocumentHeightContext && object == self.webView.scrollView) {");
  });
});

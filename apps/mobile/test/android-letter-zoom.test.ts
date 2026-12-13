import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("allows pinch zoom and panning without overlay buttons in the Android web view", () => {
  const source = readFileSync(new URL(
    "../modules/ohmail-shell/android/src/main/java/app/ohmail/shell/ShellView.kt", import.meta.url,
  ), "utf8");
  const settings = source.split("w.settings.apply {")[1]?.split("\n    }")[0];
  expect(settings).toContain("setSupportZoom(true)");
  expect(settings).toContain("builtInZoomControls = true");
  expect(settings).toContain("displayZoomControls = false");
  expect(settings).not.toContain("setSupportZoom(false)");
});

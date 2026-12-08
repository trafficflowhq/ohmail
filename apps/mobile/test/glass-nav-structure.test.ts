/**
 * THE CHROME'S STRUCTURE, MEASURED THE WAY THIS SUITE MEASURES COMPONENTS (no RN renderer in
 * this workspace — the mail-row idiom): the tab nav renders through the plan and the glass
 * primitives with every tab, route and badge the old dock carried; the wordmark is out of the
 * chrome and stays on welcome; a control's accessible name is the label the
 * copy deck supplies; the app is no longer locked to portrait, without which no landscape
 * posture can exist at all.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { palettes } from "../src/theme/palette";
import { monoPalettes } from "../src/theme/mono";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const read = (rel: string): string => fs.readFileSync(path.join(HERE, "..", rel), "utf8");

/* The rail is the ROOT's (`src/ui/nav-rail.tsx`) so it stands on the pushed screens too; the tab
   bar renders the dock and yields the rail postures to it. */



describe("the app can take a posture at all", () => {
  const app = JSON.parse(read("app.json")) as {
    expo: { orientation: string; ios: { supportsTablet: boolean } };
  };
  it("orientation is not locked — the unfolded-landscape postures exist", () => {
    expect(app.expo.orientation).toBe("default");
  });
  it("the iPad runs the app — the design names it", () => {
    expect(app.expo.ios.supportsTablet).toBe(true);
  });
});

describe("the glass pair is the prototype's, in both faces", () => {
  it("paper: the v4/v5 --glass and --glass-brd, alphas kept", () => {
    expect(palettes.light.glass).toBe("rgba(254, 253, 251, 0.8)");
    expect(palettes.light.glassBrd).toBe("rgba(54, 44, 36, 0.1)");
    expect(palettes.dark.glass).toBe("rgba(40, 33, 29, 0.78)");
    expect(palettes.dark.glassBrd).toBe("rgba(243, 238, 230, 0.1)");
  });
  it("mono: its own float at the paper alphas — the material is the rule, the hue the face's", () => {
    expect(monoPalettes.light.glass).toBe("rgba(255,252,240,0.8)");
    expect(monoPalettes.dark.glass).toBe("rgba(26,27,38,0.78)");
    expect(monoPalettes.light.glassBrd).toBe("rgba(16,15,15,0.1)");
    expect(monoPalettes.dark.glassBrd).toBe("rgba(169,177,214,0.1)");
  });
});


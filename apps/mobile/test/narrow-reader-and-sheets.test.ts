import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { withoutComments } from "../../../scripts/lib/source-scan.mjs";

vi.mock("react-native", () => ({ Keyboard: { addListener: () => ({ remove() {} }) }, Platform: { OS: "android" } }));
import { keyboardLift } from "../src/ui/keyboard-lift";
import { sheetRoom } from "../src/ui/sheet-bounds";

/**
 * THE READER AND ITS SHEETS ON A NARROW WINDOW. The composer's footer wraps rather than starting
 * off-screen; a sheet with a text field rises above the Android keyboard, which the platform's
 * keyboard-avoiding view does not do inside a modal drawn edge to edge; and the from-line gives the
 * address way first. There is no renderer here: the rules are driven and the components read for
 * applying them; the rig's frames are the acceptance.
 */

const read = (rel: string) => withoutComments(readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), "utf8"));
const SHEET = read("src/ui/Sheet.tsx");

describe("a sheet rises above the keyboard", () => {
  it("on Android by the keyboard's height; on iOS the keyboard-avoiding view does it", () => {
    expect(keyboardLift("android", 812)).toBe(812);
    expect(keyboardLift("android", 812, 24)).toBe(836);
    expect(keyboardLift("android", -4)).toBe(0);
    expect(keyboardLift("ios", 812)).toBe(0);
    expect(sheetRoom(0, 812), "the room pads its foot by the lift").toMatchObject({ justifyContent: "flex-end", paddingBottom: 812 });
  });
});



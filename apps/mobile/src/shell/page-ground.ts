/**
 * THE PAGE'S OWN GROUND: the colour the shared views stand on (the paper face, by the system's scheme). Native draws
 * it wherever it stands beside or before the page (the strip under the status bar, the instant before the page has
 * drawn), so the page and the native edge read as one surface.
 */
import { useColorScheme } from "react-native";
import { design } from "@ohmail/tokens/design";

export function usePageGround(): string {
  return design.faces.paper[useColorScheme() === "dark" ? "dark" : "light"].ground;
}

import { MONO_PALETTES } from "@ohmail/tokens/mono-palettes";
import { isPreferenceOperation } from "@trafficflow/core/ui-preferences";
import { it, expect, vi } from "vitest";
import { webStarter } from "./journeys/bench/web-starter.js";

it("keeps calendar setup specific to the shared settings journey", async () => {
  const startBench = vi.fn();
  const web = webStarter(startBench);
  await web("W-s", "settings-general", "expanded");
  expect(startBench.mock.calls[0]?.[2].calendar).toBe(false);
  await web("W-s", "settings-general", "expanded", true);
  expect(startBench.mock.calls[1]?.[2].calendar).toBe(true);
});

it("accepts every palette offered by the switcher", () => {
  for (const { slug } of MONO_PALETTES)
    expect(
      isPreferenceOperation({ member: "palette", mode: "edit", action: "set", value: slug ?? "" }),
      slug ?? "standard",
    ).toBe(true);
});

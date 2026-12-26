import { useState, type ReactNode, type Ref } from "react";
import { ChoiceTiles } from "@ohmail/ui/base";
import { SettingNote } from "@ohmail/ui/mail";
import type { ProviderPreset } from "@ohmail/client-engine/providers";
import type { ConnectForm } from "@ohmail/app-logic/mailboxes/connect/use-connect-form";
import type { Text } from "../../text/index.js";

/** The tile of the provider that is no preset: its mail reaches other apps only through its own bridge. */
const BRIDGE = "the-bridge-provider";

/**
 * THE ONE NAME THE GENERIC ENTRY GOES BY ON A SURFACE. The chooser that connects on the press keeps its
 * tiles short; the plain list says the entry out in full. The Proton note quotes this entry by name, so the
 * name it quotes can only come from here — a sentence pointing at a label no tile wears tells the person
 * nothing.
 */
export const otherTileName = (picker: Text, compact: boolean): string =>
  picker(compact ? "otherShort" : "otherLabel");

/** Whether a tile answers to the typed words: by its label, and for the tile with no preset also by the name it prints. */
export const matchesProvider = (preset: ProviderPreset, query: string, picker: Text): boolean =>
  preset.label.toLowerCase().includes(query) ||
  (preset.manual === true && otherTileName(picker, true).toLowerCase().includes(query));

/**
 * THE PROVIDERS, one tile each, and among them the one whose mail reaches other apps only through its own bridge:
 * its tile connects nothing and says why. Choosing a tile is the form's first act: nothing is pre-chosen but what
 * the typed address chose, and a tile pressed by the person is never overridden.
 */
export function ProviderTiles({
  form,
  picker,
  bridgeHere,
  onPick,
  onManual,
  onBridge,
  query = "",
  ref,
}: {
  form: ConnectForm;
  picker: Text;
  /** This shell's engine dials a server on this computer, where the bridge runs. */
  bridgeHere: boolean;
  onPick?: (manual: boolean) => void;
  onManual?: (() => void) | undefined;
  onBridge?: (() => void) | undefined;
  query?: string;
  ref?: Ref<HTMLDivElement>;
}): ReactNode {
  const [bridge, setBridge] = useState(false);
  const open = bridge || form.bridged;
  const chosen = form.preset?.id ?? null;
  const other = otherTileName(picker, Boolean(onPick));
  const presets = [
    ...form.presets.filter((preset) => !preset.manual),
    ...form.presets.filter((preset) => preset.manual),
  ];
  return (
    <div ref={ref} className="mbx-connect-part">
      <ChoiceTiles
        label={picker("label")}
        options={[
          ...presets.map((preset) => ({
            value: preset.id,
            label: preset.manual
              ? other
              : onPick && preset.id === "microsoft"
                ? picker("microsoftShort")
                : onPick && preset.id === "icloud"
                  ? picker("icloudShort")
                  : preset.label,
            dim: query !== "" && !matchesProvider(preset, query, picker),
          })),
          {
            value: BRIDGE,
            label: onPick ? picker("protonShort") : form.bridgeLabel,
            dim: !form.bridgeLabel.toLowerCase().includes(query),
          },
        ]}
        value={bridge ? BRIDGE : (chosen ?? (open ? BRIDGE : null))}
        onChange={(value) => {
          if (value === BRIDGE) {
            if (onBridge) onBridge();
            else setBridge((was) => !was);
            return;
          }
          setBridge(false);
          form.choose(value);
          const manual = form.presets.find((preset) => preset.id === value)?.manual === true;
          if (manual) onManual?.();
          onPick?.(manual);
        }}
      />
      {open ? (
        <SettingNote>{picker(bridgeHere ? "protonNoteDesktop" : "protonNote", { other })}</SettingNote>
      ) : null}
    </div>
  );
}

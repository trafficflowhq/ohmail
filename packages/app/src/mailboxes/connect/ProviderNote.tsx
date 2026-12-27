import type { ReactNode } from "react";
import { Button, Icon } from "@ohmail/ui/base";
import { SettingNote } from "@ohmail/ui/mail";
import {
  appPasswordPresetFor,
  providerById,
  type ProviderPreset,
} from "@ohmail/app-logic/mailboxes/connect/providers";
import { useText, type Text } from "../../text/index.js";

/**
 * The preset's own two links, its prerequisite first: opened only by the person's own press, beside the form and
 * never in its place (what was typed stays), and the provider is told nothing of where the person came from.
 */
export function ProviderHelp({ preset, picker }: { preset: ProviderPreset; picker: Text }): ReactNode {
  if (!preset.helpUrl && !preset.prereqUrl) return null;
  const link = (href: string, word: string) => (
    <Button kind="quiet" size="s" href={href} outside wrap>
      {picker(word)}
    </Button>
  );
  return (
    <div className="mbx-provider-help">
      {preset.prereqUrl ? link(preset.prereqUrl, `prereq_${preset.id}`) : null}
      {preset.helpUrl ? link(preset.helpUrl, `help_${preset.id}`) : null}
    </div>
  );
}

/** The preset of a connected mailbox that takes an app password: its stored one, else its address's. */
export function appPasswordPresetOf(m: { provider: string; address: string }): ProviderPreset | null {
  const stored = providerById(m.provider);
  const preset = stored.manual ? appPasswordPresetFor(m.address) : stored;
  return preset?.appPassword ? preset : null;
}

/** Beside a connected mailbox's new password: its provider's own pages for one, where it takes an app password. */
export function NewPasswordPages({ of }: { of: { provider: string; address: string } }): ReactNode {
  const picker = useText("providerPicker");
  const preset = appPasswordPresetOf(of);
  return preset ? <ProviderHelp preset={preset} picker={picker} /> : null;
}

/**
 * What the chosen provider needs, and how its mailbox is reached. Where the tile connects another way, the caller's
 * sentence stands in its place; the provider's own links stay under it only where a password still connects there:
 * app-password advice beside the provider's sign-in would be a false instruction.
 */
export function ProviderNote({
  preset,
  picker,
  instead,
  help,
}: {
  preset: ProviderPreset;
  picker: Text;
  /** A sentence that takes the note's place. */
  instead: string | null;
  /** The provider's links stand under the note: a password connects this tile here. */
  help: boolean;
}): ReactNode {
  if (preset.id === "gmail" && instead === null) return null;
  if (instead !== null && !help) return <SettingNote>{instead}</SettingNote>;
  return (
    <div className="mbx-connect-part">
      {/* The lead is the words the sentence leans on; the catalogue still holds it and the sentence as two entries. */}
      {instead === null ? (
        <SettingNote>{[{ strong: picker("needLabel") }, ` ${picker(`need_${preset.id}`)}`]}</SettingNote>
      ) : null}
      <SettingNote>{instead ?? picker(`note_${preset.id}`)}</SettingNote>
      <ProviderHelp preset={preset} picker={picker} />
    </div>
  );
}

/** Gmail's App Password method, shown below the method choice and only while that method is selected. */
export function GmailPasswordGuide({ preset, picker }: { preset: ProviderPreset; picker: Text }): ReactNode {
  return (
    <div className="mbx-connect-part">
      <SettingNote>{picker("need_gmail")}</SettingNote>
      <ProviderHelp preset={preset} picker={picker} />
      <details className="mbx-manual-ports">
        <summary className="mbx-manual-disclosure">
          {picker("gmailEdgeSummary")} <Icon name="down" size={16} className="mbx-manual-arrow" />
        </summary>
        <SettingNote>{picker("note_gmail")}</SettingNote>
      </details>
    </div>
  );
}

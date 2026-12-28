import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { Blank, Button, Sentence } from "@ohmail/ui/base";
import { SettingActs, SettingNote } from "@ohmail/ui/mail";
import { isProtonAddress } from "@ohmail/app-logic/mailboxes/connect/providers";
import { plainSeparators } from "@ohmail/app-logic/session/call-link";
import type { Drawn } from "./drawn.js";
import type { ConnectFormProps } from "./contract.js";
import { DeviceSignIn } from "./DeviceSignIn.js";
import { WaysOut } from "./Lines.js";
import { matchesProvider, ProviderTiles, otherTileName } from "./ProviderTiles.js";

export function ProviderChoice({
  drawn,
  page,
  onPick,
  returning,
}: {
  drawn: Drawn;
  page: NonNullable<ConnectFormProps["page"]>;
  onPick: (manual: boolean) => void;
  returning: RefObject<boolean>;
}): ReactNode {
  const { form, text, door, say, words, ask } = drawn;
  const [typed, setTyped] = useState(form.state.typed.address);
  const [bridge, setBridge] = useState(false);
  const standalone = ask.purpose.kind === "standalone";
  const picker = text("providerPicker");
  const raw = typed.trim().toLowerCase();
  const address = raw.includes("@");
  // A name pasted from a page carries nonbreaking spaces and hyphens; the tiles answer to plain ones.
  const query = address ? raw : plainSeparators(raw);
  const matching = address
    ? form.preset
    : form.presets.find((preset) => matchesProvider(preset, query, picker));
  // The bridge tile's own comparison: the name it prints answers to the typed words.
  const bridgeHit = !address && !matching && form.bridgeLabel.toLowerCase().includes(query);
  const tiles = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!returning.current) return;
    returning.current = false;
    tiles.current?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')?.focus();
  }, [returning]);
  if (bridge) {
    const pickAnother = () => setBridge(false);
    return page(
      <div className="mbx-connect-part" data-page-filling-form="">
        <div data-page-form-sentence="">
          <Sentence size="xl" level={1} end="hot">
            {picker("protonShort")}
          </Sentence>
        </div>
        {/* The name quoted is the one the chooser's generic tile wears, since that is where this page
            hands the person back to. */}
        <SettingNote>
          {picker(door.localServerWait ? "protonNoteDesktop" : "protonNote", {
            other: otherTileName(picker, true),
          })}
        </SettingNote>
        <div data-page-form-submit="">
          <SettingActs>
            <Button size="l" onPress={pickAnother}>
              {text("phoneDoor")("form.pickAnother")}
            </Button>
          </SettingActs>
        </div>
      </div>,
      pickAnother,
    );
  }
  return page(
    <>
      {/* A sign-in by code that ended (refused, declined, expired) is said over the choice it handed back to: a code
          resumed after a reload ends here, before any tile was picked. */}
      {form.code?.kind === "ended" ? <DeviceSignIn result={form.code} stop={form.stopCode} /> : null}
      <ProviderTiles
        ref={tiles}
        form={form}
        picker={picker}
        bridgeHere={door.localServerWait}
        query={address ? "" : query}
        onPick={onPick}
        onBridge={standalone ? () => setBridge(true) : undefined}
      />
      <WaysOut d={drawn} showLater={false} />
    </>,
    null,
    <span onBlur={form.lookUp}>
      <Blank
        label={say(words.address)}
        placeholder=""
        size={5}
        value={typed}
        onChange={(value) => {
          setTyped(value);
          const nextAddress = value.includes("@") ? value : "";
          if (nextAddress !== form.state.typed.address) form.type("address", nextAddress);
        }}
        onEnter={() => {
          // An empty query matches every label, so it would pick the first provider by accident.
          if (!query) return;
          if (standalone && (isProtonAddress(query) || bridgeHit)) return setBridge(true);
          if (!matching) return form.lookUp();
          form.choose(matching.id);
          onPick(matching.manual === true);
        }}
      />
    </span>,
    ask.later,
  );
}

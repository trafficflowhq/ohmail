import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { standingDayWord } from "@ohmail/app-logic/text/format";
import { Button, Dialog, Field, Menu, MenuItem } from "@ohmail/ui/base";
import { SettingLine } from "@ohmail/ui/mail";
import { useLocale, useText, useTimeZone, type Text } from "../../text/index.js";
import { passkeyMayGo, type Passkey, type SecurityModel } from "./model.js";
import { nameWith, type Outside } from "../way-out/index.js";
import { Verb } from "./Verb.js";

/** A passkey's name: its person's word for it, or what it is where nobody named it. */
const passkeyName = (passkey: Passkey, own: Text): string => passkey.label || own("passkey");

/** Each passkey a line with its own menu, and the way to another one where this device can make it. */
export function Passkeys({
  model,
  passkeys,
  mayGo,
  phone,
  canManage,
  outside,
}: {
  readonly model: SecurityModel;
  readonly passkeys: readonly Passkey[];
  readonly mayGo: boolean;
  readonly phone?: boolean;
  readonly canManage: boolean;
  readonly outside?: Outside;
}) {
  const own = useText("accountSecurity");
  const { working } = model;
  const menus = useRef(new Set<HTMLButtonElement>());
  return (
    <>
      {passkeys.map((passkey) => (
        <PasskeyLine
          key={passkey.id}
          menus={menus}
          passkey={passkey}
          model={model}
          mayGo={mayGo}
          phone={phone}
          canManage={canManage}
          outside={outside}
        />
      ))}
      {canManage && model.addPasskey ? (
        <SettingLine
          label={own(passkeys.length === 0 ? "passkey" : "anotherPasskey")}
          icon={phone ? "key" : undefined}
          narrow="detail"
        >
          <Verb
            phone={phone}
            name={own("addPasskey")}
            word={own("add")}
            working={working === "addPasskey"}
            off={working !== null}
            press={model.addPasskey}
            outside={outside}
          />
        </SettingLine>
      ) : null}
    </>
  );
}

function PasskeyLine({
  menus,
  passkey,
  model,
  mayGo,
  phone,
  canManage,
  outside,
}: {
  /** The menu buttons that stand: a line that goes hands the keys to another one's. */
  readonly menus: RefObject<Set<HTMLButtonElement>>;
  readonly passkey: Passkey;
  readonly model: SecurityModel;
  readonly mayGo: boolean;
  readonly phone?: boolean;
  readonly canManage: boolean;
  readonly outside?: Outside;
}) {
  const own = useText("accountSecurity");
  const locale = useLocale();
  const zone = useTimeZone();
  const more = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    const button = more.current;
    const all = menus.current;
    if (button === null) return;
    all.add(button);
    return () => {
      all.delete(button);
      if (button.ownerDocument.activeElement === button) [...all][0]?.focus({ preventScroll: true });
    };
  }, [menus]);
  const name = passkeyName(passkey, own);
  const day = (iso: string) => standingDayWord(iso, new Date(), locale, zone);
  const added = own("passkeyAdded", { day: day(passkey.createdAt) });
  const used = passkey.lastUsedAt === null ? null : own("passkeyUsed", { day: day(passkey.lastUsedAt) });
  const press = (verb: (id: string) => void) => () => {
    setOpen(false);
    verb(passkey.id);
  };
  return (
    <SettingLine
      label={name}
      icon={phone ? "key" : undefined}
      description={used === null ? added : `${added} · ${used}`}
      narrow="detail"
    >
      {canManage ? (
        <>
          <Button
            ref={more}
            kind="quiet"
            size="s"
            icon="more"
            opens="menu"
            label={own("passkeyMore", { name })}
            expanded={open}
            onPress={() => setOpen((was) => !was)}
          />
          <Menu
            anchor={more}
            right
            label={own("passkeyMore", { name })}
            open={open}
            onClose={() => setOpen(false)}
          >
            <MenuItem
              icon={outside ? "go" : "write"}
              label={outside && nameWith(own("rename"), outside)}
              opens={outside ? undefined : "dialog"}
              onPress={press(model.askRenamePasskey)}
            >
              {own("rename")}
            </MenuItem>
            <MenuItem
              icon={outside ? "go" : "trash"}
              label={outside && nameWith(own("remove"), outside)}
              opens={outside ? undefined : "dialog"}
              disabled={!mayGo}
              description={mayGo ? undefined : own("lastFactor")}
              onPress={press(model.askRemovePasskey)}
            >
              {own("remove")}
            </MenuItem>
          </Menu>
        </>
      ) : null}
    </SettingLine>
  );
}

/** What is asked about one passkey: its new name, or whether it goes and what goes with it. */
export function PasskeyQuestion({
  model,
  passkeys,
}: {
  readonly model: SecurityModel;
  readonly passkeys: readonly Passkey[];
}) {
  const t = useText("security");
  const own = useText("accountSecurity");
  const { passkey } = model;
  const subject = passkey.at === "rest" ? undefined : passkeys.find((each) => each.id === passkey.id);
  const cancel = { label: t("cancel") };
  if (subject === undefined || passkey.at === "rest") return null;
  if (passkey.at === "remove") {
    return (
      <Dialog
        open
        onClose={model.cancelPasskey}
        title={own("removePasskeyAsk", { name: passkeyName(subject, own) })}
        hot
        line={own("removePasskeyLine")}
        confirm={{ label: own("remove"), onPress: model.confirmPasskey, disabled: model.working !== null }}
        cancel={cancel}
      />
    );
  }
  const off = model.working !== null || passkey.label.trim() === "";
  return (
    <Dialog
      open
      onClose={model.cancelPasskey}
      title={own("renamePasskey")}
      confirm={{ label: own("rename"), onPress: model.confirmPasskey, disabled: off }}
      cancel={cancel}
    >
      <NameField
        label={own("passkeyName")}
        value={passkey.label}
        onChange={model.typePasskey}
        onEnter={off ? undefined : model.confirmPasskey}
      />
    </Dialog>
  );
}

/** The name being typed takes the keys as its question opens, the old name selected. */
function NameField(p: {
  readonly label: string;
  readonly value: string;
  readonly onChange: (label: string) => void;
  readonly onEnter?: () => void;
}) {
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    field.current?.focus({ preventScroll: true });
    field.current?.select();
  }, []);
  return <Field {...p} ref={field} maxLength={60} />;
}

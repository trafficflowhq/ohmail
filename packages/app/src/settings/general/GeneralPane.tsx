import { useEffect, useId, useRef, useState } from "react";
import { RadioLines, Seg, design, hueStyle } from "@ohmail/ui/base";
import { LookPicture, SettingLine, SettingsSheet, SettingTile, SettingTiles } from "@ohmail/ui/mail";
import { MONO_PALETTES } from "@ohmail/tokens/mono-palettes";
import { useText, type Text } from "../../text/index.js";
import type { GeneralModel, LookFace, ServerSwitch, ThemeChoice } from "./model.js";
import { GENERAL_NAMESPACE } from "./namespace.js";
import { PaletteSwatches } from "./PaletteSwatches.js";
import "./subject-picture.css";

export interface GeneralPaneProps {
  readonly model: GeneralModel;
  readonly showMessages?: boolean;
}

/** General: the language, the appearance, how messages are drawn and sent, and the host's own line. */
export function GeneralPane({ model, showMessages = true }: GeneralPaneProps) {
  const t = useText("settings");
  const g = useText(GENERAL_NAMESPACE);
  return (
    <>
      {model.language ? <LanguageSheet language={model.language} t={t} /> : null}
      <AppearanceSheet model={model} mail={showMessages} t={t} g={g} />
      {showMessages ? <MessagesSheet model={model} t={t} g={g} /> : null}
      {model.defaultMail ? <SettingsSheet>{model.defaultMail()}</SettingsSheet> : null}
    </>
  );
}

function LanguageSheet({ language, t }: { language: NonNullable<GeneralModel["language"]>; t: Text }) {
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const hintId = useId();
  const alive = useAlive();
  const choose = (next: string) => {
    // A second press while the first is still being written would race it.
    if (saving || language.busy || next === language.value) return;
    setSaving(true);
    setFailed(false);
    language
      .set(next)
      .catch(() => {
        if (alive.current) setFailed(true);
      })
      .finally(() => {
        if (alive.current) setSaving(false);
      });
  };
  return (
    <SettingsSheet wants={failed ? { word: t("notSaved"), line: t("languageFailed") } : undefined}>
      <SettingLine label={t("language")} describedBy={hintId} narrow="under">
        <RadioLines
          kind="switch"
          label={t("languageAria")}
          value={language.value}
          onChange={choose}
          busy={saving || language.busy}
          options={language.choices.map((id) => ({ value: id, label: t(`languageName.${id}`) }))}
        />
      </SettingLine>
      <p id={hintId} className="oh-vh">
        {t(language.local ? "languageHintLocal" : "languageHint")}
      </p>
    </SettingsSheet>
  );
}

function AppearanceSheet(props: { model: GeneralModel; mail: boolean; t: Text; g: Text }) {
  const { model, mail, t, g } = props;
  const { theme, look, textSize, trashInSidebar } = model;
  const scope = look.scope;
  const rows = [
    { who: g("picture.first"), address: g("picture.first"), time: g("picture.firstTime") },
    { who: g("picture.second"), address: g("picture.second"), time: g("picture.secondTime") },
  ] as const;
  const tile = (face: LookFace, name: string, tag?: string) => (
    <SettingTile
      name={name}
      tag={tag}
      on={look.face === face}
      onPress={() => face !== look.face && look.set(face)}
    >
      <LookPicture face={face} scheme={look.scheme} title={g("picture.title")} rows={rows} />
    </SettingTile>
  );
  return (
    <SettingsSheet title={g("appearance")}>
      <SettingLine label={t("theme")}>
        <Seg<ThemeChoice>
          label={t("themeAria")}
          value={theme.value}
          onChange={(next) => next !== theme.value && theme.set(next)}
          options={[
            { value: "light", label: t("themeLight") },
            { value: "system", label: t("themeAuto") },
            { value: "dark", label: t("themeDark") },
          ]}
        />
      </SettingLine>
      <SettingLine label={t("face")} narrow="under">
        {scope ? (
          <RadioLines
            kind="switch"
            label={g("lookScope")}
            value={scope.governs === "all" ? "all" : "device"}
            disabled={scope.busy}
            options={[
              { value: "all", label: g("allDevices") },
              { value: "device", label: g("thisDevice") },
            ]}
            onChange={(next) => {
              if (scope.governs !== "all" && next === "all") scope.applyAll();
              else if (scope.governs !== "device" && next === "device") scope.pin?.();
            }}
          />
        ) : null}
      </SettingLine>
      <SettingTiles label={g("lookChoice")}>
        {tile("paper", t("facePaper"))}
        {tile("mono", t("faceMono"), look.follows ? g("followsOmarchy") : undefined)}
      </SettingTiles>
      {look.face === "mono" && !look.follows && look.palette ? (
        <>
          <SettingLine label={g("palette")} value={paletteName(look.palette.value, g)} />
          <PaletteSwatches
            label={g("paletteChoice")}
            standard={g("paletteStandard")}
            value={look.palette.value}
            scheme={look.scheme}
            onChange={look.palette.set}
          />
        </>
      ) : null}
      <SettingLine label={t("textSize")} narrow="under">
        <Seg
          label={t("textSizeAria")}
          value={String(textSize.value)}
          onChange={(next) => {
            const n = Number(next);
            if (n !== textSize.value) textSize.set(n);
          }}
          options={textSize.choices.map((n) => ({ value: String(n), label: t("textSizeValue", { n }) }))}
        />
      </SettingLine>
      {mail ? (
        <SettingLine
          label={g("trashInSidebar")}
          description={g("trashOnPhones")}
          toggle={{ on: trashInSidebar.value, onChange: trashInSidebar.set }}
        />
      ) : null}
    </SettingsSheet>
  );
}

/** The chosen palette's name: Standard's in the reader's language, a theme's own name otherwise. */
function paletteName(slug: string | null, g: Text): string {
  return MONO_PALETTES.find((p) => p.slug === slug)?.name ?? g("paletteStandard");
}

function MessagesSheet({ model, t, g }: { model: GeneralModel; t: Text; g: Text }) {
  const { imageQuality, afterVerb, subject, threadOrder, mailboxChip, images, pixels } = model;
  const imagesWrite = useServerWrite();
  const reportsWrite = useServerWrite();
  const reports = model.reports;
  const pixelsWrite = useServerWrite();
  const failed =
    reports && reportsWrite.failed
      ? t("reports.failed")
      : imagesWrite.failed
        ? t("images.failed")
        : pixelsWrite.failed
          ? t("pixels.failed")
          : null;
  const failure = failed ? { word: t("notSaved"), line: failed } : undefined;
  const privacy = (
    <>
      {images ? <ImagesLines images={images} write={imagesWrite} t={t} /> : null}
      {pixels ? <PixelsLines pixels={pixels} write={pixelsWrite} t={t} /> : null}
    </>
  );
  return (
    <>
      <SettingsSheet title={g("messages")} wants={reports ? undefined : failure}>
        <SettingLine label={g("subject")} />
        <SettingTiles label={g("subject")}>
          <SettingTile
            name={g("subjectHead")}
            on={subject.value === "head"}
            onPress={() => subject.set("head")}
          >
            <SubjectPicture each={false} g={g} />
          </SettingTile>
          <SettingTile
            name={g("subjectEach")}
            on={subject.value === "each"}
            onPress={() => subject.set("each")}
          >
            <SubjectPicture each g={g} />
          </SettingTile>
        </SettingTiles>
        <SettingLine label={g("threadOrder")} narrow="under">
          <RadioLines
            kind="switch"
            label={g("threadOrder")}
            value={threadOrder.value}
            onChange={threadOrder.set}
            options={[
              { value: "bottom", label: g("threadOrderBottom") },
              { value: "top", label: g("threadOrderTop") },
            ]}
          />
        </SettingLine>
        <SettingLine label={g("mailboxChip")} toggle={{ on: mailboxChip.value, onChange: mailboxChip.set }} />
        <SettingLine label={t("imageQuality")} narrow="under">
          <Seg
            label={t("imageQualityAria")}
            value={imageQuality.value}
            onChange={(next) => next !== imageQuality.value && imageQuality.set(next)}
            options={imageQuality.choices.map((id) => ({ value: id, label: t(`imageQualityLevel.${id}`) }))}
          />
        </SettingLine>
        <SettingLine label={t("afterVerb")} narrow="under">
          <Seg
            label={t("afterVerbAria")}
            value={afterVerb.value}
            onChange={(next) => next !== afterVerb.value && afterVerb.set(next)}
            options={afterVerb.choices.map((id) => ({ value: id, label: t(`afterVerbChoice.${id}`) }))}
          />
        </SettingLine>
        {!reports ? privacy : null}
      </SettingsSheet>
      {reports ? (
        <SettingsSheet title={t("reports.privacy")} wants={failure}>
          {privacy}
          <SettingLine
            label={t("reports.title")}
            description={t("reports.detail") + (reports.self ? " " + t("reports.local") : "")}
            off={reportsWrite.pending}
            toggle={{ on: reports.enabled, onChange: (next) => reportsWrite.run(() => reports.set(next)) }}
          />
        </SettingsSheet>
      ) : null}
    </>
  );
}

function SubjectPicture({ each, g }: { each: boolean; g: Text }) {
  return (
    <span className="subject-picture" data-shared={each ? undefined : ""} aria-hidden="true">
      {!each && <b className="subject-picture-heading">{g("subjectSample")}</b>}
      {["subjectSample", "subjectReplySample"].map((sample, index) => (
        <span className="subject-picture-letter" key={sample}>
          {each && <b className="subject-picture-subject">{g(sample)}</b>}
          <i
            className="subject-picture-avatar"
            style={hueStyle(index === 0 ? design.tagHues.terracotta : design.tagHues.slate)}
          />
          <i className="subject-picture-name" />
          <i className="subject-picture-line" />
          <i className="subject-picture-line" />
        </span>
      ))}
    </span>
  );
}

function ImagesLines({ images, write, t }: { images: ServerSwitch; write: ServerWrite; t: Text }) {
  return (
    <SettingLine
      label={t("images.title")}
      off={write.pending}
      toggle={{ on: !images.blocked, onChange: (load) => write.run(() => images.set(!load)) }}
    />
  );
}

function PixelsLines({ pixels, write, t }: { pixels: ServerSwitch; write: ServerWrite; t: Text }) {
  return (
    <SettingLine
      label={t("pixels.title")}
      off={write.pending}
      toggle={{ on: pixels.blocked, onChange: (block) => write.run(() => pixels.set(block)) }}
    />
  );
}

interface ServerWrite {
  readonly pending: boolean;
  readonly failed: boolean;
  run(write: () => Promise<unknown>): void;
}

/** One write at a time; the line draws the server's answer, and a refusal is said until the next press. */
function useServerWrite(): ServerWrite {
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const alive = useAlive();
  return {
    pending,
    failed,
    run(write) {
      if (pending) return;
      setPending(true);
      setFailed(false);
      write()
        .catch(() => {
          if (alive.current) setFailed(true);
        })
        .finally(() => {
          if (alive.current) setPending(false);
        });
    },
  };
}

function useAlive() {
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  return alive;
}

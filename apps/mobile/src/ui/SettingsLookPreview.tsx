import appearanceDe from "@ohmail/app/settings/appearance.de.json";
import appearanceEn from "@ohmail/app/settings/appearance.en.json";
import { design } from "@ohmail/tokens/design";
import { View } from "react-native";
import { useLocale } from "../i18n/LocaleProvider";
import { useTheme, type FaceName, paletteOf } from "../theme";
import { avatarColors, mailSize } from "../theme/mail";
import { useMailFonts } from "../theme/mail-fonts";
import { Txt } from "./base";

const size = (value: string) => Number.parseFloat(value);

export function SettingsLookPreview({ face, palette }: { face: FaceName; palette?: string | null }) {
  const theme = useTheme();
  const { picture } = (useLocale() === "de" ? appearanceDe : appearanceEn).settingsGeneral;
  const fonts = useMailFonts();
  const c = design.faces[face][theme.scheme];
  const mono = face === "mono" ? paletteOf(theme.scheme, face, palette ?? null) : null;
  const colors = {
    ground: mono?.canvas ?? c.ground,
    sheet: mono?.panel ?? c.sheet,
    ink: mono?.ink ?? c.ink,
    hot: mono?.accent ?? c.hot,
    open: mono?.tint2 ?? c["row-open"],
    openDot: mono?.accent ?? c["row-open-dot"],
    openInk: mono?.onAccent ?? c["on-row-open"],
    openInk2: mono?.onAccent ?? c["on-row-open2"],
  };
  const paper = face === "paper";
  const body = fonts ? { fontFamily: paper ? "PaperBody700" : "PaperMono500", fontWeight: undefined } : undefined;
  const title = fonts ? { fontFamily: paper ? "PaperDisplay" : "PaperMono500", fontWeight: undefined } : undefined;
  const round = size(c["av-r"]);
  const marker = size(c["dot-size"]) * size(c["t-title"]);
  const messages = [
    { who: picture.first, time: picture.firstTime },
    { who: picture.second, time: picture.secondTime },
  ];
  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{
      height: 156, backgroundColor: colors.ground, borderRadius: size(c["r-row"]),
      paddingTop: size(c.s3), paddingHorizontal: size(c.s3), overflow: "hidden",
    }}>
      <View style={{
        flex: 1, backgroundColor: colors.sheet, borderTopLeftRadius: size(c["r-sheet"]),
        borderTopRightRadius: size(c["r-sheet"]), paddingHorizontal: size(c.s2), paddingTop: size(c.s3),
        borderWidth: size(c.ringw), borderColor: c.ring,
      }}>
        <View style={{ flexDirection: "row", alignItems: "baseline", gap: 2,
          paddingLeft: size(c.s1) + size(c.gutter), marginBottom: size(c.s2) }}>
          <Txt variant={paper ? "cardTitle" : "bodyMedium"} style={[{ color: colors.ink }, title]}>{picture.title}</Txt>
          <View style={{ width: marker, height: marker, borderRadius: size(c["dot-r"]), backgroundColor: colors.hot }} />
        </View>
        {messages.map(({ who, time }, i) => {
          const open = i === 0;
          const avatar = avatarColors(who, theme);
          const circle = size(c["av-s"]);
          return (
            <View key={who} style={{
              flexDirection: "row", alignItems: "center", minHeight: size(c["h-l"]),
              paddingLeft: size(c.s1), paddingRight: size(c.s3), borderRadius: size(c["r-row"]),
              backgroundColor: open ? colors.open : undefined,
            }}>
              <View style={{ width: size(c.gutter), paddingLeft: size(c.s2) }}>
                <View style={{
                  width: circle, height: circle, borderRadius: round, justifyContent: "center", alignItems: "center",
                  backgroundColor: open && paper ? colors.sheet : avatar.background,
                  borderWidth: size(c["av-ring"]), borderColor: c["btn-ring"],
                }}>
                  <Txt variant="caption" style={[{ color: open && paper ? colors.ink : avatar.ink }, title]}>{who[0]}</Txt>
                  <View style={{
                    position: "absolute", left: -3, top: -3, width: paper ? 10 : 8, height: paper ? 10 : 8,
                    borderRadius: size(c["dot-r"]), backgroundColor: open ? colors.openDot : colors.hot,
                  }} />
                </View>
              </View>
              <Txt variant={paper ? "bodyMedium" : "caption"} numberOfLines={1}
                style={[{ flex: 1, color: open ? colors.openInk : colors.ink }, body]}>
                {who}
              </Txt>
              <Txt variant="meta" tabular style={{ marginLeft: mailSize.inset, color: open ? colors.openInk2 : (mono?.ink2 ?? c.ink2) }}>{time}</Txt>
            </View>
          );
        })}
      </View>
    </View>
  );
}

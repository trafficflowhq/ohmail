/**
 * @ohmail/ui — the Blanc design system as React components.
 *
 * Structure is read from light falloff: white panels on an off-white
 * canvas, sculpted by the four-step lift shadow ladder instead of
 * borders. Tokens come from @ohmail/tokens (fidelity-locked against
 * the canonical prototype); wrap your app in an element with the
 * `mo-canvas` class to get the ground styles.
 */
import "@ohmail/tokens/tokens.css";
/* faces.css adds the NEW slots' paper defaults; mono.css must come after tokens.css —
   its base selectors tie tokens.css's on specificity and win by order (both files say so). */
import "@ohmail/tokens/faces.css";
import "@ohmail/tokens/mono.css";
import "./base.css";
import "./primitives/date-picker.css";

/* theme */
export {
  ThemeProvider,
  useTheme,
  useOptionalTheme,
  themeInitScript,
  linuxDesktopDevice,
  nextSchemePreference,
} from "./theme/ThemeProvider.js";
export type {
  ThemePreference,
  ResolvedTheme,
  /* What "the system" is, when the host knows better than the media query — the desktop's
     Omarchy feed answers this, and every other host omits it. */
  SystemSchemeSource,
  MonoFollowSource,
  FaceName,
  LayoutName,
  ThemeContextValue,
  ThemeProviderProps,
  /* The storage door this package DECLARES and does not implement — the host hands one in, so
     nothing here reaches the client engine. `@ohmail/client-engine/durable` returns this shape. */
  StorageDoor,
  StorageVerdict,
  ThemePersistence,
} from "./theme/ThemeProvider.js";
/* The scheme crossfade — the ONE helper the provider's stamp and the desktop's live theme feed
   both go through, so nothing else animates the scheme. */
export {
  armSchemeTransitions,
  resetSchemeTransitionsForTests,
  setViewTransitions,
  withSchemeTransition,
} from "./theme/scheme-transition.js";

/* icons */
export { Icon, ICON_PATHS } from "./icons.js";
export type { IconName, IconProps } from "./icons.js";

/* primitives */
export { Button } from "./primitives/Button.js";
export type { ButtonProps, ButtonVariant } from "./primitives/Button.js";
export { Kbd } from "./primitives/Kbd.js";
export type { KbdProps } from "./primitives/Kbd.js";
export { SplitButton } from "./primitives/SplitButton.js";
export type { SplitButtonProps } from "./primitives/SplitButton.js";
export { Chip, Badge, TagDot, TAG_HUES } from "./primitives/Chip.js";
export type {
  ChipProps,
  ChipVariant,
  ChipAction,
  BadgeProps,
  BadgeVariant,
  TagDotProps,
  TagHueName,
} from "./primitives/Chip.js";
export { Avatar } from "./primitives/Avatar.js";
export { AddressText } from "./primitives/AddressText.js";
export type { AddressTextProps } from "./primitives/AddressText.js";
export type { AvatarProps } from "./primitives/Avatar.js";
export { SegmentedControl } from "./primitives/SegmentedControl.js";
export type { SegmentedControlProps, SegmentOption } from "./primitives/SegmentedControl.js";
export { DatePicker } from "./primitives/DatePicker.js";
export type { DatePickerProps, DatePickerLabels } from "./primitives/DatePicker.js";
export { Switch } from "./primitives/Switch.js";
export type { SwitchProps } from "./primitives/Switch.js";
export { Spinner } from "./primitives/Spinner.js";
export type { SpinnerProps } from "./primitives/Spinner.js";
export { ToastContext, ToastHost, useToast, useOptionalToast } from "./primitives/Toast.js";
export type { ToastHostProps, ToastOptions, ToastFn } from "./primitives/Toast.js";
export { Card } from "./primitives/Card.js";
export type { CardProps, CardLift } from "./primitives/Card.js";
export { Waterline } from "./primitives/Waterline.js";
export type { WaterlineProps } from "./primitives/Waterline.js";
export { InfoNote } from "./primitives/InfoNote.js";
export type { InfoNoteProps } from "./primitives/InfoNote.js";
export { Gloss, placeGloss, GLOSS_EDGE, GLOSS_GAP } from "./primitives/Gloss.js";
export type { GlossProps, GlossPlacement, GlossPosition } from "./primitives/Gloss.js";
export { TextField } from "./primitives/TextField.js";
export type {
  TextFieldProps,
  TextFieldInputProps,
  TextFieldAreaProps,
  TextFieldShape,
} from "./primitives/TextField.js";
export { Banner } from "./primitives/Banner.js";
export type { BannerProps } from "./primitives/Banner.js";

/* composites */
export { RailNav } from "./composites/RailNav.js";
export type {
  RailNavProps,
  RailGroup,
  RailItem,
  RailTagItem,
  RailMailbox,
} from "./composites/RailNav.js";
export { MessageRow, ROW_PREVIEW_MAX_CHARS } from "./composites/MessageRow.js";
export type { MessageRowProps, MessageRowSpoken, MessageRowTag } from "./composites/MessageRow.js";
export { ListPane, ListGroupLabel, ListRows } from "./composites/ListPane.js";
export type { ListPaneProps } from "./composites/ListPane.js";
export { StreamCard, StreamArt } from "./composites/StreamCard.js";
export type { StreamCardProps, StreamArtProps } from "./composites/StreamCard.js";
export { estimateCardHeight, estimateClipReserve, STREAM_CARD_FALLBACK_PX, STREAM_RESERVE_MIN_PX } from "./composites/stream-estimate.js";
export type { StreamCardEstimateInput } from "./composites/stream-estimate.js";
export { ReadingPane, ReadColumn } from "./composites/ReadingPane.js";
export type { ReadingPaneProps, ReadingPaneAttachment } from "./composites/ReadingPane.js";
export { Reader } from "./composites/Reader.js";
export type { ReaderProps } from "./composites/Reader.js";
export { DecisionBar, DECISION_KEY, DECISION_QUIET } from "./composites/DecisionBar.js";
export type {
  DecisionBarCopy,
  DecisionBarProps,
  DecisionCapsuleCopy,
  DecisionDestination,
  DecisionScope,
} from "./composites/DecisionBar.js";
export { Doorbell } from "./composites/Doorbell.js";
export type { DoorbellProps } from "./composites/Doorbell.js";
export { BulkStrip, BulkProgress, AskWell, SizeLadder } from "./composites/BulkStrip.js";
export type {
  BulkStripProps,
  BulkProgressProps,
  AskWellProps,
  AskWellState,
  SizeLadderProps,
} from "./composites/BulkStrip.js";
export { CommandPalette } from "./composites/CommandPalette.js";
export type { CommandPaletteProps, Command } from "./composites/CommandPalette.js";
export { ProtectedBlock } from "./composites/ProtectedBlock.js";
export type { ProtectedBlockProps } from "./composites/ProtectedBlock.js";
export { SearchBox, Facets } from "./composites/SearchBox.js";
export type { SearchBoxProps, FacetsProps, FacetGroup } from "./composites/SearchBox.js";
export {
  SettingsSection,
  SettingsSubhead,
  SettingsRow,
  SettingsNote,
  SettingsTitle,
  SettingsLead,
  SettingsField,
  SettingsChoice,
  SettingsVerdict,
  SettingsActions,
  SettingsBanner,
  VipChip,
} from "./composites/Settings.js";
export type {
  SettingsSectionProps,
  SettingsSubheadProps,
  SettingsRowProps,
  SettingsNoteProps,
  SettingsTitleProps,
  SettingsLeadProps,
  SettingsFieldProps,
  SettingsChoiceProps,
  SettingsChoiceOption,
  SettingsVerdictProps,
  SettingsVerdictState,
  SettingsActionsProps,
  SettingsBannerProps,
  VipChipProps,
} from "./composites/Settings.js";
export { PilesStack } from "./composites/PilesStack.js";
export type { PilesStackProps, Pile, PileItem } from "./composites/PilesStack.js";
export { FocusReplyOverlay } from "./composites/FocusReplyOverlay.js";
export type {
  FocusReplyOverlayProps,
  FocusReplyMessage,
} from "./composites/FocusReplyOverlay.js";

/* hooks */
export { FIRST_LINES_PX, LANDING_QUIET_MS, READ_HOLD_MS, SCROLL_KEYS, useSeenOnScroll } from "./hooks/useSeenOnScroll.js";
export type { UseSeenOnScrollOptions, SeenObserver } from "./hooks/useSeenOnScroll.js";
export { useCommandPalette } from "./hooks/useCommandPalette.js";
export type { CommandPaletteState } from "./hooks/useCommandPalette.js";

/* format */
export { formatFileSize } from "./format/file-size.js";
export { uiZoom, cssRect, cssPoint, cssViewport, UI_ZOOM_VAR } from "./ui-zoom.js";
export type { CssRect } from "./ui-zoom.js";
export { BODY_PAGE_CHARS, BODY_PAGE_LINES, pageEnd, pageEnds } from "./format/long-text.js";
// A line of squares longer than its room: the run that stands, its "+N" counts and its taper.
export { SQUARES_TAPER, squaresWindow, type SquaresWindow } from "./squares-window.js";

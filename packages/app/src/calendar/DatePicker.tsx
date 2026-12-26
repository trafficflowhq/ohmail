import { Menu } from "@ohmail/ui/base";
import { MonthPicker, type MonthPickerProps } from "./MonthPicker.js";

/** The month in a card at the control that opened it, which has the keys again once a day is picked or it closes. */
export function DatePicker({
  anchor,
  label,
  onClose,
  ...month
}: MonthPickerProps & { anchor: HTMLElement; label: string; onClose: () => void }) {
  return (
    <Menu open portal anchored fit="beside" kind="card" anchor={anchor} label={label} onClose={onClose}>
      <MonthPicker {...month} />
    </Menu>
  );
}

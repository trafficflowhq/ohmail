/** A whole-hour bare offset: the platform's own offset zone answers null to some readers, Etc/GMT does not. */
const FIXED_HOUR = /^([+-])(\d{2}):00$/;

/** Android WebView reports the device's GMT setting as a bare offset. */
export function deviceZone(zone = Intl.DateTimeFormat().resolvedOptions().timeZone): string {
  if (zone === "+00:00" || zone === "-00:00") return "UTC";
  const fixed = FIXED_HOUR.exec(zone);
  if (fixed !== null) {
    const hour = Number(fixed[2]);
    // Etc/GMT carries the opposite sign, so a device ahead of UTC takes the minus; only these hours have such a name.
    const ahead = fixed[1] === "+";
    if (hour >= 1 && (ahead ? hour <= 14 : hour <= 12)) {
      try {
        return new Intl.DateTimeFormat("en", { timeZone: `Etc/GMT${ahead ? "-" : "+"}${hour}` }).resolvedOptions().timeZone;
      } catch {
        // Let Calendar explain an unknown zone instead of guessing the time.
        return zone;
      }
    }
  }
  try {
    return new Intl.DateTimeFormat("en", { timeZone: zone }).resolvedOptions().timeZone;
  } catch {
    // Let Calendar explain an unknown zone instead of guessing the time.
    return zone;
  }
}

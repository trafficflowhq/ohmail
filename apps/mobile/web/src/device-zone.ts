/** Android WebView reports the device's GMT setting as a bare offset. */
export function deviceZone(zone = Intl.DateTimeFormat().resolvedOptions().timeZone): string {
  if (zone === "+00:00" || zone === "-00:00") return "UTC";
  try {
    return new Intl.DateTimeFormat("en", { timeZone: zone }).resolvedOptions().timeZone;
  } catch {
    // Let Calendar explain an unknown zone instead of guessing the time.
    return zone;
  }
}

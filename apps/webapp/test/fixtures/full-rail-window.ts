/** Mount the desktop rail with its labels, counts and folder tree. The default window uses the icon strip. */
export function fullRailWindow(): () => void {
  const previous = Object.getOwnPropertyDescriptor(window, "innerWidth")!;
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1440 });
  return () => { Object.defineProperty(window, "innerWidth", previous); };
}

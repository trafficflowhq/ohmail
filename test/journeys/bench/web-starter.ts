const FLAVOUR_OF = { "W-m": "managed", "W-s": "selfhost", "W-d": "demo" } as const;
type Flavour = (typeof FLAVOUR_OF)[keyof typeof FLAVOUR_OF];

/** Keep fixture choices independent of loading the browser and its build. */
export function webStarter<Size, Bench>(
  start: (
    flavour: Flavour,
    place: string,
    features: { calendar: boolean; composeSend: boolean },
    size: Size,
  ) => Promise<Bench>,
) {
  return (setting: string, place: string, size: Size, calendar = false) => {
    const flavour = FLAVOUR_OF[setting as keyof typeof FLAVOUR_OF];
    if (!flavour) throw new Error(`the web bench has no setting ${setting}`);
    return start(
      flavour,
      place,
      { calendar: place === "calendar" || calendar, composeSend: place === "compose" },
      size,
    );
  };
}

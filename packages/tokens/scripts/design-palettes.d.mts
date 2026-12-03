export interface MonoPaletteSwatch {
  panel: string;
  accent: string;
}
export interface MonoPaletteSource {
  choices: { slug: string | null; name: string | null; light: MonoPaletteSwatch; dark: MonoPaletteSwatch }[];
  sets: Record<
    string,
    { mode: "light" | "dark"; light: Record<string, string>; dark: Record<string, string> }
  >;
}
export function palettesOf(source: unknown): MonoPaletteSource;
export function monoPalettesTs(source: MonoPaletteSource, header: string): string;
export function monoPaletteSetsTs(source: MonoPaletteSource, header: string): string;

/* The one part of pngjs the browser tests read: decoding a screenshot into RGBA pixels. pngjs ships no types. */
declare module "pngjs" {
  export interface PNGData {
    width: number;
    height: number;
    data: Buffer;
  }
  export const PNG: {
    sync: { read(buffer: Buffer): PNGData };
  };
}

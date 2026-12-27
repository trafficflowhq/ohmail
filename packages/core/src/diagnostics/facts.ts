/**
 * THE BUILD AND THE PLATFORM, NARROWED: the two sections the diagnostic file and a mail to support share, each value
 * through its own closed set or grammar. Apart from the file's builder, which carries the log's whole field census.
 */
import {
  DIAGNOSTIC_ARCH, DIAGNOSTIC_OS, memberOr,
  type DiagnosticArch, type DiagnosticOs, type DiagnosticSurface,
} from "./vocab.js";

export interface BuildSection { k: "build"; surface: DiagnosticSurface; version: string | null; commit: string | null }
export interface PlatformSection { k: "platform"; os: DiagnosticOs | null; arch: DiagnosticArch | null; osVersion: string | null }
export interface BuildInput { version?: string | null; commit?: string | null }
export interface PlatformInput { os?: string | null; arch?: string | null; osVersion?: string | number | null }

const VERSION_RE = /^\d{1,4}\.\d{1,4}\.\d{1,6}(?:-[0-9A-Za-z.]{1,32})?$/;
const COMMIT_RE = /^(?:[0-9a-f]{7,40}|dev)$/;
const OS_VERSION_RE = /^\d{1,5}(?:\.\d{1,5}){0,3}$/;

const text = (re: RegExp, v: unknown): string | null => (typeof v === "string" && re.test(v) ? v : null);

export const buildSection = (surface: DiagnosticSurface, build: BuildInput): BuildSection => ({
  k: "build", surface, version: text(VERSION_RE, build.version), commit: text(COMMIT_RE, build.commit),
});

export const platformSection = ({ os, arch, osVersion }: PlatformInput): PlatformSection => ({
  k: "platform",
  os: memberOr(DIAGNOSTIC_OS, os),
  arch: memberOr(DIAGNOSTIC_ARCH, arch),
  osVersion: text(OS_VERSION_RE, typeof osVersion === "number" ? String(osVersion) : osVersion),
});

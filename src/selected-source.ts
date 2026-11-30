import { osMetadata } from './os-metadata.js';
import { samePath, unsupportedDrive } from './platform.js';
import { realpath } from "node:fs/promises";
import { basename, extname, resolve } from "node:path";
import { readBounded, sha256 } from "./catalogue.js";
import { DeliveryError, fail } from "./errors.js";

export interface SelectedContent {
  identity: string;
  origin: string;
  sha256: string;
  bytes: number;
  selection: "whole-file";
  status: "available" | "empty";
  body: string;
}

export interface SelectedSource {
  metadata: Omit<SelectedContent, "status" | "body">;
  read(): Promise<SelectedContent>;
}

async function readSource(path: string): Promise<Buffer> {
  try {
    if ((process.platform === 'win32' ? !samePath(await realpath(path), path) : await realpath(path) !== path))
      fail("SOURCE_INVALID", "Select a regular source file without symbolic links.");
    return await readBounded(path);
  } catch (error) {
    if (unsupportedDrive(error)) throw error;
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      fail("SOURCE_MISSING", "The selected source is missing; no source wording was delivered.");
    if (error instanceof DeliveryError) {
      if (error.code === "SOURCE_INVALID") throw error;
      fail("SOURCE_INVALID", "The selected source must be a regular file of at most 1 MiB.");
    }
    fail("SOURCE_UNAVAILABLE", "The selected source could not be read; no source wording was delivered.");
  }
}

function decode(source: Buffer): string {
  try {
    // Preserve a UTF-8 BOM as content so the body and byte hash describe the same text.
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(source);
  } catch {
    fail("SOURCE_INVALID", "The selected source is not valid UTF-8.");
  }
}

export async function pinSelectedSource(path: string, origin: string): Promise<SelectedSource> {
  const selected = resolve(path);
  if (osMetadata(basename(selected)) || ![".txt", ".md", ".markdown"].includes(extname(selected).toLowerCase()))
    fail("SOURCE_INVALID", "Select a whole UTF-8 .txt, .md or .markdown file.");
  if (!origin.trim() || Buffer.byteLength(origin) > 2048)
    fail("SOURCE_INVALID", "Supply a non-empty source origin of at most 2048 UTF-8 bytes.");
  const initial = await readSource(selected);
  decode(initial);
  const hash = sha256(initial);
  const metadata = {
    identity: sha256(JSON.stringify({ origin, sha256: hash, selection: "whole-file" })),
    origin,
    sha256: hash,
    bytes: initial.length,
    selection: "whole-file" as const,
  };
  return {
    metadata,
    async read() {
      const current = await readSource(selected);
      if (sha256(current) !== hash)
        fail("SOURCE_CHANGED", "The selected source differs from its launch revision; no source wording was delivered. Ask the operator to select and launch the intended revision.");
      return {
        ...metadata,
        status: current.length === 0 ? "empty" as const : "available" as const,
        body: decode(current),
      };
    },
  };
}

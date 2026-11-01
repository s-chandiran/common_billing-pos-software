import { randomUUID } from 'node:crypto';
import { createReadStream, existsSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export type ProofKind = { ext: 'png' | 'jpg' | 'webp' | 'pdf'; mime: string };

const MIME_BY_EXT: Record<ProofKind['ext'], string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  webp: 'image/webp',
  pdf: 'application/pdf',
};

export const MAX_PROOF_BYTES = 5 * 1024 * 1024;

/** Decides the type from the bytes, never from the client's filename or Content-Type. Raster
 *  images and PDF only: SVG is a script-bearing document (see the shop-logo rule). */
export function detectProofKind(buffer: Buffer): ProofKind | null {
  if (buffer.length < 12) return null;
  if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return { ext: 'png', mime: MIME_BY_EXT.png };
  }
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return { ext: 'jpg', mime: MIME_BY_EXT.jpg };
  if (buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') {
    return { ext: 'webp', mime: MIME_BY_EXT.webp };
  }
  if (buffer.subarray(0, 5).toString('ascii') === '%PDF-') return { ext: 'pdf', mime: MIME_BY_EXT.pdf };
  return null;
}

/** Writes the proof under a server-generated name (the tenant id is a prefix only for the
 *  operator's benefit; the name is never taken from the upload). Returns the stored file name. */
export function saveProof(dir: string, tenantId: string, buffer: Buffer, kind: ProofKind): string {
  const name = `${tenantId}_${randomUUID()}.${kind.ext}`;
  writeFileSync(resolve(join(dir, name)), buffer);
  return name;
}

export function deleteProof(dir: string, name: string): void {
  try {
    unlinkSync(resolve(join(dir, name)));
  } catch {
    // already gone
  }
}

/** Opens a stored proof for streaming, or null. The stored name is validated so a poisoned
 *  `proof_path` can never point outside the directory. */
export function openProof(dir: string, name: string): { stream: NodeJS.ReadableStream; mime: string } | null {
  if (!/^[A-Za-z0-9-]+_[0-9a-f-]{36}\.(png|jpg|webp|pdf)$/.test(name)) return null;
  const full = resolve(join(dir, name));
  if (!full.startsWith(resolve(dir)) || !existsSync(full)) return null;
  const ext = name.slice(name.lastIndexOf('.') + 1) as ProofKind['ext'];
  return { stream: createReadStream(full), mime: MIME_BY_EXT[ext] };
}

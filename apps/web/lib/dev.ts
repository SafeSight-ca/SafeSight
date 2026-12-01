import 'server-only';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import type { FileStorage } from './storage';

/**
 * Development-only helpers, for running the dashboard on a laptop without
 * Supabase Auth or Storage. They are OFF unless BOTH are true:
 *   NODE_ENV === 'development' (next dev; Vercel always runs production) and
 *   SAFESIGHT_DEV_LOGIN === '1'.
 */
export const devMode = () => process.env.NODE_ENV === 'development' && process.env.SAFESIGHT_DEV_LOGIN === '1';

export const DEV_USER_COOKIE = 'ss_dev_user';

/** Files in a local folder instead of Supabase Storage, served by /api/dev/files. */
export function localStorage(root: string): FileStorage {
  const safe = (p: string) => {
    const full = normalize(join(root, p));
    if (!full.startsWith(normalize(root))) throw new Error('bad path');
    return full;
  };
  return {
    async createUploadUrl(path) { return { url: `/api/dev/files/${path}` }; },
    async createDownloadUrl(path) { return `/api/dev/files/${path}`; },
    async download(path) {
      const full = safe(path);
      if (!existsSync(full)) throw new Error('not found');
      const data = readFileSync(full);
      return { data: data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer, contentType: 'application/octet-stream' };
    },
  };
}

export function readLocalFile(root: string, path: string): Buffer | null {
  const full = normalize(join(root, path));
  if (!full.startsWith(normalize(root)) || !existsSync(full)) return null;
  return readFileSync(full);
}

export function writeLocalFile(root: string, path: string, data: Buffer) {
  const full = normalize(join(root, path));
  if (!full.startsWith(normalize(root))) throw new Error('bad path');
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, data);
}

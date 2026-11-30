import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { AppError } from './errors';

/** File storage behind one small interface, so Cloudflare R2 can replace Supabase later. */
export interface FileStorage {
  createUploadUrl(path: string): Promise<{ url: string; token?: string }>;
  createDownloadUrl(path: string, expiresInSeconds?: number): Promise<string>;
  /** Reads a stored file (used to send voice notes to speech-to-text). */
  download(path: string): Promise<{ data: ArrayBuffer; contentType: string }>;
}

export const EVIDENCE_BUCKET = 'evidence';

const EXT: Record<string, string> = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/heic': 'heic',
  'audio/m4a': 'm4a', 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/wav': 'wav', 'audio/mpeg': 'mp3', 'audio/webm': 'webm',
  'video/mp4': 'mp4', 'video/quicktime': 'mov',
};

/** Storage path for a new evidence file: <project>/<yyyy>/<mm>/<clientId>.<ext> */
export function evidencePath(projectId: string, clientId: string, contentType: string, now = new Date()): string {
  const ext = EXT[contentType];
  if (!ext) throw new AppError('INVALID', `unsupported content type ${contentType}`);
  const mm = String(now.getUTCMonth() + 1).padStart(2, '0');
  return `${projectId}/${now.getUTCFullYear()}/${mm}/${clientId}.${ext}`;
}

export function createSupabaseStorage(client: SupabaseClient): FileStorage {
  const bucket = () => client.storage.from(EVIDENCE_BUCKET);
  return {
    async createUploadUrl(path) {
      const { data, error } = await bucket().createSignedUploadUrl(path);
      if (error || !data) throw new AppError('CONFLICT', `could not create upload URL: ${error?.message}`);
      return { url: data.signedUrl, token: data.token };
    },
    async createDownloadUrl(path, expiresInSeconds = 3600) {
      const { data, error } = await bucket().createSignedUrl(path, expiresInSeconds);
      if (error || !data) throw new AppError('NOT_FOUND', `file not found: ${path}`);
      return data.signedUrl;
    },
    async download(path) {
      const { data, error } = await bucket().download(path);
      if (error || !data) throw new AppError('NOT_FOUND', `file not found: ${path}`);
      return { data: await data.arrayBuffer(), contentType: data.type || 'application/octet-stream' };
    },
  };
}

export function supabaseAdmin(): SupabaseClient {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set');
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

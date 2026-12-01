import 'server-only';
import type { Db } from './db';
import { createPostgresDb } from './db-postgres';
import { createSupabaseStorage, supabaseAdmin, type FileStorage } from './storage';
import { AppError } from './errors';
import type { Ctx } from './context';
import { createOpenAITranscriber, type Transcriber } from './voice/transcriber';
import { devMode, localStorage } from './dev';

let db: Db | undefined;
let storage: FileStorage | undefined;
let transcriber: Transcriber | undefined;

let transcriberOverride: Transcriber | undefined;
/** Tests use a fake speech-to-text. */
export function setTranscriberForTests(t: Transcriber) { transcriberOverride = t; }

export function getTranscriber(): Transcriber {
  if (transcriberOverride) return transcriberOverride;
  if (!transcriber) {
    const key = process.env.OPENAI_API_KEY;
    if (!key) throw new AppError('CONFLICT', 'OPENAI_API_KEY is not set (put it in the .env file at the repo root)');
    transcriber = createOpenAITranscriber(key);
  }
  return transcriber;
}

export function getDb(): Db {
  if (!db) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error('DATABASE_URL is not set (put it in the .env file at the repo root)');
    if (url.includes('[YOUR-')) throw new Error('DATABASE_URL still has the [YOUR-DATABASE-PASSWORD] placeholder');
    db = createPostgresDb(url);
  }
  return db;
}

export function getStorage(): FileStorage {
  if (!storage) {
    const devDir = process.env.SAFESIGHT_DEV_STORAGE_DIR;
    storage = devMode() && devDir ? localStorage(devDir) : createSupabaseStorage(supabaseAdmin());
  }
  return storage;
}

/**
 * Checks the Supabase access token in "Authorization: Bearer <token>".
 * HTTP callers are always people (actorType "user"); the agent runs inside
 * the backend and calls the services directly with actorType "ai".
 */
export async function authenticate(req: Request): Promise<Ctx> {
  const header = req.headers.get('authorization') ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!token) throw new AppError('UNAUTHENTICATED', 'sign in first');
  const { data, error } = await supabaseAdmin().auth.getUser(token);
  if (error || !data.user) throw new AppError('UNAUTHENTICATED', 'your session has expired; sign in again');
  return { db: getDb(), userId: data.user.id, actorType: 'user', storage: getStorage() };
}

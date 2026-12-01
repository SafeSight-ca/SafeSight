import { devMode, readLocalFile, writeLocalFile } from '@/lib/dev';

/** Development only: serves files from SAFESIGHT_DEV_STORAGE_DIR. 404 everywhere else. */
export async function GET(_req: Request, { params }: { params: Promise<{ path: string[] }> }) {
  const dir = process.env.SAFESIGHT_DEV_STORAGE_DIR;
  if (!devMode() || !dir) return new Response('Not found', { status: 404 });
  const path = (await params).path.join('/');
  const data = readLocalFile(dir, path);
  if (!data) return new Response('Not found', { status: 404 });
  const type = path.endsWith('.png') ? 'image/png' : path.endsWith('.wav') ? 'audio/wav' : path.endsWith('.webm') ? 'audio/webm' : path.endsWith('.m4a') ? 'audio/mp4' : 'image/jpeg';
  return new Response(new Uint8Array(data), { headers: { 'content-type': type } });
}

/** Development only: the browser uploads here instead of to a Supabase signed URL. */
export async function PUT(req: Request, { params }: { params: Promise<{ path: string[] }> }) {
  const dir = process.env.SAFESIGHT_DEV_STORAGE_DIR;
  if (!devMode() || !dir) return new Response('Not found', { status: 404 });
  const path = (await params).path.join('/');
  writeLocalFile(dir, path, Buffer.from(await req.arrayBuffer()));
  return new Response(null, { status: 200 });
}

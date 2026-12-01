import { NextResponse, type NextRequest } from 'next/server';

/**
 * Keeps the dashboard session fresh: when the access token is about to expire,
 * swap the refresh token for new tokens before the page renders.
 * (Next.js 16 "proxy", formerly middleware. API routes use Bearer tokens and are skipped.)
 */
export async function proxy(req: NextRequest) {
  const access = req.cookies.get('ss_at')?.value;
  const refresh = req.cookies.get('ss_rt')?.value;
  if (!refresh || (access && !expiresSoon(access))) return NextResponse.next();

  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return NextResponse.next();
  const res = await fetch(`${url}/auth/v1/token?grant_type=refresh_token`, {
    method: 'POST',
    headers: { apikey: key, 'content-type': 'application/json' },
    body: JSON.stringify({ refresh_token: refresh }),
  }).catch(() => null);
  if (!res?.ok) {
    const out = NextResponse.next();
    out.cookies.delete('ss_at');
    out.cookies.delete('ss_rt');
    return out;
  }
  const t = (await res.json()) as { access_token: string; refresh_token: string; expires_in: number };
  // Pass the new token to this render, and store it for the next ones.
  req.cookies.set('ss_at', t.access_token);
  const out = NextResponse.next({ request: { headers: req.headers } });
  const opts = { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax' as const, path: '/' };
  out.cookies.set('ss_at', t.access_token, { ...opts, maxAge: t.expires_in });
  out.cookies.set('ss_rt', t.refresh_token, { ...opts, maxAge: 60 * 60 * 24 * 30 });
  return out;
}

function expiresSoon(jwt: string): boolean {
  try {
    const payload = JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString('utf8')) as { exp?: number };
    return !payload.exp || payload.exp * 1000 < Date.now() + 5 * 60 * 1000;
  } catch {
    return true;
  }
}

export const config = {
  matcher: ['/((?!api/|_next/|brand/|favicon.ico|icon.png|apple-icon.png|manifest.webmanifest).*)'],
};

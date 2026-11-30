export const dynamic = 'force-dynamic';

/** No sign-in needed. Used to check the deployment is up. */
export function GET() {
  return Response.json({ ok: true, service: 'safesight-api' });
}

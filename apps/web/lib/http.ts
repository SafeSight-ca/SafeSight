import 'server-only';
import { z, ZodError } from 'zod';
import { AppError } from './errors';
import { authenticate } from './server';
import type { Ctx } from './context';

type Params = Record<string, string>;

let auth: (req: Request) => Promise<Ctx> = authenticate;
/** Tests replace sign-in with a fixed user and an in-memory database. */
export function setAuthenticatorForTests(fn: (req: Request) => Promise<Ctx>) { auth = fn; }
type Handler<P extends Params> = (req: Request, ctx: Ctx, params: P) => Promise<unknown>;

/** Wraps a route: sign-in check, JSON response, and errors as { error: { code, message } }. */
export function route<P extends Params = Params>(handler: Handler<P>) {
  return async (req: Request, context: { params: Promise<P> }) => {
    try {
      const ctx = await auth(req);
      const data = await handler(req, ctx, await context.params);
      return Response.json(data ?? { ok: true });
    } catch (e) {
      return errorResponse(e);
    }
  };
}

export function errorResponse(e: unknown): Response {
  if (e instanceof AppError) {
    return Response.json({ error: { code: e.code, message: e.message, details: e.details } }, { status: e.status });
  }
  if (e instanceof ZodError) {
    return Response.json({ error: { code: 'INVALID', message: 'invalid input', details: e.issues } }, { status: 400 });
  }
  console.error(e);
  // Show the real reason while developing; hide it in production.
  const message = process.env.NODE_ENV === 'development' && e instanceof Error ? e.message : 'something went wrong';
  return Response.json({ error: { code: 'INTERNAL', message } }, { status: 500 });
}

export async function body<T extends z.ZodType>(req: Request, schema: T): Promise<z.infer<T>> {
  let json: unknown;
  try { json = await req.json(); } catch { throw new AppError('INVALID', 'body must be JSON'); }
  return schema.parse(json);
}

export function query<T extends z.ZodType>(req: Request, schema: T): z.infer<T> {
  return schema.parse(Object.fromEntries(new URL(req.url).searchParams));
}

export const id = z.guid();
export const optionalId = z.guid().optional();

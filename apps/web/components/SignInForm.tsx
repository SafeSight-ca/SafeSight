'use client';

import { useActionState } from 'react';
import { signIn, type FormState } from '@/app/actions';

export function SignInForm() {
  const [state, action, pending] = useActionState(signIn, { ok: true, message: '' } as FormState);
  return (
    <form action={action} className="stack">
      <label className="field">Email<input name="email" type="email" autoComplete="username" required /></label>
      <label className="field">Password<input name="password" type="password" autoComplete="current-password" required /></label>
      <button type="submit" className="primary" disabled={pending}>{pending ? 'Signing in…' : 'Sign in'}</button>
      {state.message && <div className="msg err">{state.message}</div>}
    </form>
  );
}

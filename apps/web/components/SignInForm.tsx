'use client';

import { useActionState, useEffect } from 'react';
import { signIn, type FormState } from '@/app/actions';
import { track } from '@/lib/analytics';

export function SignInForm() {
  const [state, action, pending] = useActionState(signIn, { ok: true, message: '' } as FormState);
  useEffect(() => { if (!state.ok && state.message) track('$exception', { error_code: 'sign_in_failed' }); }, [state]);
  return (
    <form action={action} className="stack" onSubmit={() => track('sign_in_started')}>
      <label className="field">Email<input name="email" type="email" autoComplete="username" required /></label>
      <label className="field">Password<input name="password" type="password" autoComplete="current-password" required /></label>
      <button type="submit" className="primary" disabled={pending}>{pending ? 'Signing in…' : 'Sign in'}</button>
      {state.message && <div className="msg err">{state.message}</div>}
    </form>
  );
}

/**
 * Sends alert emails. Uses Resend (resend.com) when RESEND_API_KEY is set; with no
 * key there is no mailer, and alerts still show in the app.
 */
export interface Email { to: string; subject: string; text: string; html: string }
export interface Mailer { name: string; send(email: Email): Promise<void> }

export const APP_URL = () => (process.env.APP_URL || 'https://app.safesight.ca').replace(/\/$/, '');

let override: Mailer | null | undefined;
/** Tests use a fake mailer (or null for "not set up"). */
export function setMailerForTests(m: Mailer | null | undefined) { override = m; }

export function mailerFromEnv(): Mailer | null {
  if (override !== undefined) return override;
  const key = process.env.RESEND_API_KEY;
  if (!key) return null;
  const from = process.env.ALERTS_FROM || 'SafeSight <alerts@safesight.ca>';
  return {
    name: 'resend',
    async send(email) {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        body: JSON.stringify({ from, to: [email.to], subject: email.subject, text: email.text, html: email.html }),
      });
      if (!res.ok) throw new Error(`Resend ${res.status}: ${(await res.text()).slice(0, 200)}`);
    },
  };
}

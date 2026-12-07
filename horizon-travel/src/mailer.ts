import type { Store } from './store/index.js';

/**
 * Every email goes into the outbox table first (the desk can always see what was sent or not).
 * If RESEND_API_KEY and MAIL_FROM are set, it is sent through Resend (https://resend.com).
 * With no provider configured, nothing leaves the server and the desk shows it as "not sent".
 * Swap providers by changing deliver() only.
 */
export class Mailer {
  constructor(private store: Store, private env: NodeJS.ProcessEnv = process.env) {}

  get configured() { return !!(this.env.RESEND_API_KEY && this.env.MAIL_FROM); }

  async send(to: string, subject: string, body: string): Promise<{ id: number; sent: boolean }> {
    const id = await this.store.addOutbox({ to, subject, body });
    if (!this.configured) {
      if (this.env.NODE_ENV !== 'test') console.log(`[mail] not sent (no provider configured) -> ${to}: ${subject}`);
      return { id, sent: false };
    }
    try {
      await this.deliver(to, subject, body);
      await this.store.markOutbox(id, { sentAt: new Date() });
      return { id, sent: true };
    } catch (e) {
      await this.store.markOutbox(id, { error: (e as Error).message.slice(0, 500) });
      return { id, sent: false };
    }
  }

  private async deliver(to: string, subject: string, text: string) {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${this.env.RESEND_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ from: this.env.MAIL_FROM, to: [to], subject, text }),
    });
    if (!r.ok) throw new Error(`email provider ${r.status}: ${(await r.text()).slice(0, 200)}`);
  }
}

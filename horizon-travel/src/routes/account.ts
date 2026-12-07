import { Router, type Request } from 'express';
import type { App } from '../app.js';
import { BadRequest, EMAIL, parseInquiry, str } from '../validate.js';
import { clearSession, hashToken, newToken, requireCustomer, sameOrigin, sessionCustomerId, setSession } from '../auth.js';

const hits = new Map<string, number[]>();
function limited(key: string, max: number, windowMs: number) {
  const now = Date.now();
  const arr = (hits.get(key) ?? []).filter(t => now - t < windowMs);
  arr.push(now); hits.set(key, arr);
  return arr.length > max;
}

const baseUrl = (req: Request) => process.env.PUBLIC_URL?.replace(/\/$/, '') ?? `${req.protocol}://${req.get('host')}`;
const BIRTHDAY = /^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

/** Customer sign-in and the "My Horizon" account. */
export function accountRoutes(app: App) {
  const r = Router();
  r.use(sameOrigin);
  const devLinks = process.env.DEV_SHOW_LOGIN_LINK === '1' && process.env.NODE_ENV !== 'production';

  r.post('/api/login', async (req, res, next) => {
    try {
      const email = str(req.body.email, 200).toLowerCase();
      if (!EMAIL.test(email)) throw new BadRequest('a valid email is required');
      if (limited('ip:' + req.ip, 10, 15 * 60_000) || limited('em:' + email, 3, 15 * 60_000))
        return res.status(429).json({ error: 'Too many sign-in requests - please wait 15 minutes.' });
      const customer = await app.store.getCustomerByEmail(email);
      let devLink: string | undefined;
      if (customer) {
        const token = newToken();
        const minutes = app.settings.account.loginLinkMinutes;
        await app.store.saveLoginToken(hashToken(token), customer.id, new Date(Date.now() + minutes * 60_000));
        const link = `${baseUrl(req)}/login/verify?t=${token}`;
        const es = customer.language === 'es';
        await app.mailer.send(customer.email,
          es ? 'Su enlace para entrar a Horizon' : 'Your Horizon sign-in link',
          es ? `Hola ${customer.name},\n\nEntre a su cuenta Horizon con este enlace (válido ${minutes} minutos, una sola vez):\n${link}\n\nSi no lo pidió, ignore este correo.\n\nOlga y Jennifer`
             : `Hi ${customer.name},\n\nSign in to your Horizon account with this link (valid ${minutes} minutes, one use):\n${link}\n\nIf you did not ask for it, ignore this email.\n\nOlga & Jennifer`);
        if (devLinks) devLink = link;
      }
      // Same answer whether or not the email is known - the form does not reveal who our customers are.
      res.json({ ok: true, message: 'If this email has trips or inquiries with us, a sign-in link is on its way.', ...(devLink ? { devLink } : {}) });
    } catch (e) { next(e); }
  });

  r.get('/login/verify', async (req, res, next) => {
    try {
      const t = str(req.query.t, 100);
      const id = t ? await app.store.useLoginToken(hashToken(t)) : undefined;
      if (!id) return res.redirect('/account?expired=1');
      setSession(res, id, app.settings.account.sessionDays, req.secure);
      res.redirect('/account');
    } catch (e) { next(e); }
  });

  r.get('/api/account', requireCustomer, async (req, res, next) => {
    try {
      const s = await app.loyalty.summary((req as any).customerId);
      if (!s) { clearSession(res); return res.status(401).json({ error: 'Please sign in' }); }
      const c = s.customer;
      res.json({
        customer: { name: c.name, email: c.email, phone: c.phone, language: c.language, birthday: c.birthday, marketingOptIn: c.marketingOptIn },
        referralLink: `${baseUrl(req)}/?ref=${c.referralCode}`,
        program: app.loyalty.program(),
        status: s.status, balance: s.balance,
        // Customer-safe: what they paid and when. Never Horizon's margin or the supplier's net.
        trips: s.bookings.map(b => ({ id: b.id, product: b.product, status: b.status, travelStartDate: b.travelStartDate, travelEndDate: b.travelEndDate,
          totalUsd: b.customerTotalUsd, creditAppliedUsd: b.creditAppliedUsd })),
        requests: s.inquiries.map(i => ({ reference: i.reference, status: i.status, service: i.service, destination: i.destination, departDate: i.departDate, createdAt: i.createdAt })),
        activity: s.ledger.slice().reverse().map(e => ({ at: e.createdAt, kind: e.kind, amountUsd: e.amountUsd, note: e.note, expiresAt: e.expiresAt })),
      });
    } catch (e) { next(e); }
  });

  r.patch('/api/account', requireCustomer, async (req, res, next) => {
    try {
      const patch: Record<string, unknown> = {};
      if (req.body.name !== undefined) { const n = str(req.body.name, 120); if (!n) throw new BadRequest('name cannot be empty'); patch.name = n; }
      if (req.body.phone !== undefined) patch.phone = str(req.body.phone, 40) || null;
      if (req.body.language !== undefined) patch.language = req.body.language === 'es' ? 'es' : 'en';
      if (req.body.birthday !== undefined) {
        const b = str(req.body.birthday, 5);
        if (b && !BIRTHDAY.test(b)) throw new BadRequest('birthday must be MM-DD');
        patch.birthday = b || null;
      }
      if (req.body.marketingOptIn !== undefined) patch.marketingOptIn = !!req.body.marketingOptIn;
      await app.store.updateCustomer((req as any).customerId, patch);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  r.post('/api/account/trip-request', requireCustomer, async (req, res, next) => {
    try {
      const c = await app.store.getCustomer((req as any).customerId);
      if (!c) return res.status(401).json({ error: 'Please sign in' });
      const data = parseInquiry({ ...req.body, name: c.name, email: c.email, phone: c.phone ?? undefined, language: c.language });
      const i = await app.store.createInquiry({ ...data, customerId: c.id });
      res.status(201).json({ reference: i.reference });
    } catch (e) { next(e); }
  });

  r.post('/api/account/logout', (_req, res) => { clearSession(res); res.json({ ok: true }); });
  r.get('/api/account/signed-in', (req, res) => res.json({ signedIn: !!sessionCustomerId(req) }));

  return r;
}

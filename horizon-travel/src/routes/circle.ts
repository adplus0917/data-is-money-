import { Router, type Request, type Response, type NextFunction } from 'express';
import type { App } from '../app.js';
import { BadRequest, EMAIL, parseTrip, str } from '../validate.js';
import { accountSummary, hashPassword, hashToken, newReferralCode, newSession, verifyPassword } from '../circle/service.js';
import { flexibleSearch } from '../brain/flex.js';
import type { Customer } from '../types.js';

const SESSION_DAYS = 90;
const IATA = /^[A-Z]{3}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Customer (Horizon Circle) accounts: email + password, bearer session tokens - the desk pattern. */
export function circleRoutes(app: App) {
  const r = Router();

  async function startSession(customerId: number) {
    const { token, tokenHash } = newSession();
    const expires = new Date(Date.now() + SESSION_DAYS * 86_400_000).toISOString();
    await app.store.createCustomerSession(tokenHash, customerId, expires);
    return token;
  }

  async function auth(req: Request, res: Response, next: NextFunction) {
    const given = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
    const customer = given ? await app.store.customerForSession(hashToken(given)) : undefined;
    if (!customer) return res.status(401).json({ error: 'Sign in required' });
    (req as any).customer = customer;
    next();
  }
  const me = (req: Request) => (req as any).customer as Customer;

  r.post('/register', async (req, res, next) => {
    try {
      const name = str(req.body.name, 120);
      const email = str(req.body.email, 200).toLowerCase();
      const password = typeof req.body.password === 'string' ? req.body.password : '';
      if (!name) throw new BadRequest('name is required');
      if (!EMAIL.test(email)) throw new BadRequest('a valid email is required');
      if (password.length < 8) throw new BadRequest('password must be at least 8 characters');
      if (await app.store.getCustomerByEmail(email)) throw new BadRequest('an account with this email already exists - sign in instead');
      const homeAirport = str(req.body.homeAirport, 3).toUpperCase() || undefined;
      if (homeAirport && !IATA.test(homeAirport)) throw new BadRequest('homeAirport must be a 3-letter airport code');
      const birthday = str(req.body.birthday) || undefined;
      if (birthday && !DATE.test(birthday)) throw new BadRequest('birthday must be YYYY-MM-DD');
      let referredBy: number | undefined;
      const refCode = str(req.body.referralCode, 40).toUpperCase();
      if (refCode) {
        const referrer = await app.store.getCustomerByReferralCode(refCode);
        if (!referrer) throw new BadRequest('referral code not recognized');
        referredBy = referrer.id;
      }
      let referralCode = newReferralCode(name);
      while (await app.store.getCustomerByReferralCode(referralCode)) referralCode = newReferralCode(name);
      const customer = await app.store.createCustomer({
        name, email, phone: str(req.body.phone, 40) || undefined, homeAirport, birthday,
        language: req.body.language === 'es' ? 'es' : 'en',
        passwordHash: hashPassword(password), referralCode, referredBy,
      });
      const token = await startSession(customer.id);
      res.status(201).json({ token, summary: await accountSummary(app.store, app.settings, customer) });
    } catch (e) { next(e); }
  });

  r.post('/login', async (req, res, next) => {
    try {
      const email = str(req.body.email, 200).toLowerCase();
      const password = typeof req.body.password === 'string' ? req.body.password : '';
      const found = await app.store.getCustomerByEmail(email);
      if (!found || !verifyPassword(password, found.passwordHash)) throw new BadRequest('email or password not recognized');
      const { passwordHash: _drop, ...customer } = found;
      const token = await startSession(customer.id);
      res.json({ token, summary: await accountSummary(app.store, app.settings, customer) });
    } catch (e) { next(e); }
  });

  r.post('/logout', auth, async (req, res, next) => {
    try {
      const given = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
      await app.store.deleteCustomerSession(hashToken(given));
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  r.get('/me', auth, async (req, res, next) => {
    try { res.json(await accountSummary(app.store, app.settings, me(req))); } catch (e) { next(e); }
  });

  r.patch('/me', auth, async (req, res, next) => {
    try {
      const homeAirport = req.body.homeAirport !== undefined ? str(req.body.homeAirport, 3).toUpperCase() : undefined;
      if (homeAirport && homeAirport && !IATA.test(homeAirport)) throw new BadRequest('homeAirport must be a 3-letter airport code');
      const birthday = req.body.birthday !== undefined ? str(req.body.birthday) : undefined;
      if (birthday && birthday && !DATE.test(birthday)) throw new BadRequest('birthday must be YYYY-MM-DD');
      const updated = await app.store.updateCustomerProfile(me(req).id, {
        name: req.body.name !== undefined ? str(req.body.name, 120) : undefined,
        phone: req.body.phone !== undefined ? str(req.body.phone, 40) : undefined,
        homeAirport, birthday,
        language: req.body.language === 'es' ? 'es' : req.body.language === 'en' ? 'en' : undefined,
      });
      res.json(await accountSummary(app.store, app.settings, updated!));
    } catch (e) { next(e); }
  });

  r.get('/ledger', auth, async (req, res, next) => {
    try { res.json(await app.store.listLedger(me(req).id)); } catch (e) { next(e); }
  });

  r.get('/trips', auth, async (req, res, next) => {
    try { res.json(await app.store.customerBookings(me(req).id)); } catch (e) { next(e); }
  });

  r.get('/alerts', auth, async (req, res, next) => {
    try { res.json(await app.store.listCustomerAlerts(me(req).id)); } catch (e) { next(e); }
  });

  /** Save a Deal Finder search to the account. Runs it once now to set the price baseline. */
  r.post('/searches', auth, async (req, res, next) => {
    try {
      const trip = parseTrip(req.body);
      const saved = await app.store.createSavedSearch(me(req).id, trip);
      const result = await flexibleSearch({ ...trip, flexibility: 'exact' }, app.search, app.settings, app.history, 'public');
      const best = result.bestExact && !result.bestExact.isSample ? result.bestExact : undefined;
      await app.store.updateSavedSearch(saved.id, {
        lastBestUsd: best?.customerTotalUsd, lastCheckedAt: new Date().toISOString(),
      });
      res.status(201).json({ ...saved, lastBestUsd: best?.customerTotalUsd ?? null, lastCheckedAt: new Date().toISOString() });
    } catch (e) { next(e); }
  });

  r.get('/searches', auth, async (req, res, next) => {
    try { res.json(await app.store.listSavedSearches(me(req).id)); } catch (e) { next(e); }
  });

  r.delete('/searches/:id', auth, async (req, res, next) => {
    try {
      const ok = await app.store.deleteSavedSearch(me(req).id, Number(req.params.id));
      if (!ok) return res.status(404).json({ error: 'Not found' });
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  /** Public program facts for the Circle page (tiers, point value, referral bonus). */
  r.get('/program', (_req, res) => {
    const c = app.settings.circle;
    res.json({
      pointValueUsd: c.pointValueUsd, pointsPerCreditDollar: Math.round(1 / c.pointValueUsd),
      expiryMonths: c.expiryMonths, referralBonusPoints: c.referralBonusPoints,
      referralBonusUsd: c.referralBonusPoints * c.pointValueUsd, tiers: c.tiers,
    });
  });

  return r;
}

import { Router, type Request, type Response, type NextFunction } from 'express';
import { timingSafeEqual } from 'node:crypto';
import type { App } from '../app.js';
import { BadRequest, parseTrip, str } from '../validate.js';
import { flexibleSearch } from '../brain/flex.js';
import { SUPPLIERS, supplierById, DESTINATIONS } from '../connectors/suppliers.js';
import { runWatchList } from '../jobs/watchlist.js';
import { accountSummary, buildCrm, creditBooking } from '../circle/service.js';
import { addMonths } from '../circle/tiers.js';
import type { InquiryStatus, SupplierQuote } from '../types.js';

/**
 * Desk logins: DESK_TOKENS="olga:long-random-token,jennifer:another-long-random-token"
 * The desk sees margin, net fares and commission. Customers never do.
 */
function tokens(): Map<string, string> {
  const m = new Map<string, string>();
  for (const pair of (process.env.DESK_TOKENS ?? '').split(',').map(s => s.trim()).filter(Boolean)) {
    const [advisor, token] = pair.split(':');
    if (advisor && token && token.length >= 16) m.set(token, advisor);
  }
  return m;
}
const safeEq = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

function auth(req: Request, res: Response, next: NextFunction) {
  const given = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
  for (const [token, advisor] of tokens()) {
    if (given && safeEq(given, token)) { (req as any).advisor = advisor; return next(); }
  }
  res.status(401).json({ error: 'Desk login required' });
}

const STATUSES: InquiryStatus[] = ['new', 'quoted', 'booked', 'closed'];
const num = (v: unknown, field: string) => {
  const n = Number(v ?? 0);
  if (!Number.isFinite(n) || n < 0) throw new BadRequest(`${field} must be a positive number`);
  return n;
};

export function deskRoutes(app: App) {
  const r = Router();
  r.use(auth);

  r.get('/me', (req, res) => res.json({ advisor: (req as any).advisor, advisors: app.settings.advisors }));

  r.get('/inquiries', async (req, res, next) => {
    try {
      const status = str(req.query.status) as InquiryStatus;
      res.json(await app.store.listInquiries(STATUSES.includes(status) ? status : undefined));
    } catch (e) { next(e); }
  });

  r.get('/inquiries/:id', async (req, res, next) => {
    try {
      const i = await app.store.getInquiry(Number(req.params.id));
      if (!i) return res.status(404).json({ error: 'Not found' });
      res.json({ inquiry: i, events: await app.store.listEvents(i.id) });
    } catch (e) { next(e); }
  });

  r.patch('/inquiries/:id', async (req, res, next) => {
    try {
      const status = req.body.status as InquiryStatus | undefined;
      if (status && !STATUSES.includes(status)) throw new BadRequest('bad status');
      const advisorId = req.body.advisorId as string | undefined;
      if (advisorId && !app.settings.advisors.some(a => a.id === advisorId)) throw new BadRequest('unknown advisor');
      const i = await app.store.updateInquiry(Number(req.params.id), { status, advisorId }, (req as any).advisor);
      if (!i) return res.status(404).json({ error: 'Not found' });
      res.json(i);
    } catch (e) { next(e); }
  });

  /** Full search with margin - the advisor desk view (side-by-side totals per channel). */
  r.post('/search', async (req, res, next) => {
    try {
      const trip = parseTrip(req.body);
      const inquiryId = req.body.inquiryId ? Number(req.body.inquiryId) : undefined;
      const result = await flexibleSearch(trip, app.search, app.settings, app.history, 'desk', inquiryId);
      res.json(result);
    } catch (e) { next(e); }
  });

  /** "Record portal price": for suppliers with a portal but no API. */
  r.post('/portal-price', async (req, res, next) => {
    try {
      const trip = parseTrip({ ...req.body, flexibility: 'exact' });
      const def = supplierById(str(req.body.supplier));
      if (!def) throw new BadRequest('unknown supplier');
      const product = str(req.body.product, 200);
      if (!product) throw new BadRequest('product (resort / ship / flight) is required');
      const q: SupplierQuote = {
        supplier: def.id, supplierName: def.name, channel: def.channel, isSample: false, product,
        roomOrFare: str(req.body.roomOrFare, 120) || undefined, departDate: trip.departDate, nights: trip.nights,
        airUsd: num(req.body.airUsd, 'airUsd'), landUsd: num(req.body.landUsd, 'landUsd'),
        transfersUsd: num(req.body.transfersUsd, 'transfersUsd'), taxesUsd: num(req.body.taxesUsd, 'taxesUsd'),
        supplierTotalUsd: 0,
        netAirUsd: req.body.netAirUsd !== undefined && req.body.netAirUsd !== '' ? num(req.body.netAirUsd, 'netAirUsd') : undefined,
        landCommissionRate: def.landCommissionRate, airCommissionRate: def.airCommissionRate,
        premiumCabin: !!req.body.premiumCabin, included: [], notIncluded: [],
      };
      q.supplierTotalUsd = q.airUsd + q.landUsd + q.transfersUsd + q.taxesUsd;
      if (q.supplierTotalUsd <= 0) throw new BadRequest('enter at least one price');
      const reqForPricing = q.netAirUsd !== undefined ? { ...trip, kind: 'flight' as const } : trip;
      const o = await app.search.recordPortalPrice(reqForPricing, q, (req as any).advisor, req.body.inquiryId ? Number(req.body.inquiryId) : undefined);
      res.status(201).json(o);
    } catch (e) { next(e); }
  });

  r.post('/bookings', async (req, res, next) => {
    try {
      const inquiryId = Number(req.body.inquiryId);
      if (!(await app.store.getInquiry(inquiryId))) throw new BadRequest('unknown inquiry');
      const supplier = str(req.body.supplier);
      if (!supplier) throw new BadRequest('supplier is required');
      const customerId = req.body.customerId ? Number(req.body.customerId) : undefined;
      if (customerId && !(await app.store.getCustomerById(customerId))) throw new BadRequest('unknown customer');
      const id = await app.store.recordBooking({
        inquiryId, observationId: req.body.observationId ? Number(req.body.observationId) : undefined, supplier,
        supplierConfirmation: str(req.body.supplierConfirmation, 80) || undefined,
        customerTotalUsd: num(req.body.customerTotalUsd, 'customerTotalUsd'), horizonMarginUsd: num(req.body.horizonMarginUsd, 'horizonMarginUsd'),
        registeredInResortProgram: !!req.body.registeredInResortProgram, customerId,
      });
      res.status(201).json({ id });
    } catch (e) { next(e); }
  });

  // ---- Horizon Circle CRM ----
  r.get('/customers', async (_req, res, next) => {
    try { res.json(await buildCrm(app.store, app.settings)); } catch (e) { next(e); }
  });

  r.get('/customers/:id', async (req, res, next) => {
    try {
      const c = await app.store.getCustomerById(Number(req.params.id));
      if (!c) return res.status(404).json({ error: 'Not found' });
      res.json({
        summary: await accountSummary(app.store, app.settings, c),
        ledger: await app.store.listLedger(c.id),
        trips: await app.store.customerBookings(c.id),
        savedSearches: await app.store.listSavedSearches(c.id),
      });
    } catch (e) { next(e); }
  });

  /** Credit a booked trip's spend to a Circle account (earns points; fires referral/anniversary rules). */
  r.post('/customers/:id/credit', async (req, res, next) => {
    try {
      const c = await app.store.getCustomerById(Number(req.params.id));
      if (!c) return res.status(404).json({ error: 'Not found' });
      const amountUsd = num(req.body.amountUsd, 'amountUsd');
      if (amountUsd <= 0) throw new BadRequest('amountUsd must be above zero');
      const bookingId = req.body.bookingId ? Number(req.body.bookingId) : undefined;
      if (bookingId) await app.store.linkBookingCustomer(bookingId, c.id);
      const result = await creditBooking(app.store, app.settings, {
        customerId: c.id, amountUsd, bookingId, note: str(req.body.note, 300) || undefined,
      });
      res.status(201).json({ ...result, summary: await accountSummary(app.store, app.settings, c) });
    } catch (e) { next(e); }
  });

  /** Manual points adjustment: positive points add credit, negative redeem/remove (oldest points first). */
  r.post('/customers/:id/adjust', async (req, res, next) => {
    try {
      const c = await app.store.getCustomerById(Number(req.params.id));
      if (!c) return res.status(404).json({ error: 'Not found' });
      const points = Number(req.body.points);
      if (!Number.isInteger(points) || points === 0) throw new BadRequest('points must be a non-zero whole number');
      const note = str(req.body.note, 300) || undefined;
      if (points > 0) {
        await app.store.addLedgerCredit({
          customerId: c.id, kind: 'adjust', points, note,
          expiresAt: addMonths(new Date().toISOString(), app.settings.circle.expiryMonths),
        });
      } else {
        const summary = await accountSummary(app.store, app.settings, c);
        if (summary.pointsBalance < -points) throw new BadRequest(`only ${summary.pointsBalance} points available`);
        await app.store.addLedgerDebit({ customerId: c.id, kind: req.body.kind === 'redeem' ? 'redeem' : 'adjust', points: -points, note });
      }
      res.status(201).json(await accountSummary(app.store, app.settings, c));
    } catch (e) { next(e); }
  });

  r.get('/history', async (req, res, next) => {
    try {
      const destination = str(req.query.destination).toUpperCase();
      if (!destination) throw new BadRequest('destination is required');
      const f = { destination, origin: str(req.query.origin).toUpperCase() || undefined, product: str(req.query.product, 200) || undefined };
      res.json({ heatmap: await app.history.heatmap(f), leadTime: await app.history.leadTimeCurve(f) });
    } catch (e) { next(e); }
  });

  r.get('/alerts', async (req, res, next) => {
    try { res.json(await app.store.listAlerts(str(req.query.mine) ? (req as any).advisor : undefined)); } catch (e) { next(e); }
  });

  r.get('/suppliers', (_req, res) => {
    const modes = new Map(app.connectors.map(c => [c.def.id, c.mode]));
    res.json({ suppliers: SUPPLIERS.map(s => ({ ...s, mode: modes.get(s.id) ?? 'off' })), destinations: DESTINATIONS });
  });

  r.get('/founding-travelers/count', async (_req, res, next) => {
    try { res.json({ count: await app.store.countFoundingTravelers() }); } catch (e) { next(e); }
  });

  r.post('/jobs/watchlist', async (_req, res, next) => {
    try { res.json(await runWatchList(app.search, app.store, app.settings)); } catch (e) { next(e); }
  });

  return r;
}

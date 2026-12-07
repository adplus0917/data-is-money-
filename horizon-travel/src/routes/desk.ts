import { Router, type Request, type Response, type NextFunction } from 'express';
import { timingSafeEqual } from 'node:crypto';
import type { App } from '../app.js';
import { BadRequest, parseTrip, str } from '../validate.js';
import { flexibleSearch } from '../brain/flex.js';
import { SUPPLIERS, supplierById, DESTINATIONS } from '../connectors/suppliers.js';
import { runWatchList } from '../jobs/watchlist.js';
import type { InquiryStatus, SupplierQuote } from '../types.js';
import { isValidDate } from '../brain/dates.js';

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
      const inq = await app.store.getInquiry(inquiryId);
      if (!inq) throw new BadRequest('unknown inquiry');
      const supplier = str(req.body.supplier);
      if (!supplier) throw new BadRequest('supplier is required');
      const date = (v: unknown, f: string) => { const d = str(v); if (!d) return undefined; if (!isValidDate(d)) throw new BadRequest(`${f} must be YYYY-MM-DD`); return d; };
      const travelStartDate = date(req.body.travelStartDate, 'travelStartDate'), travelEndDate = date(req.body.travelEndDate, 'travelEndDate');
      if (travelStartDate && travelEndDate && travelEndDate < travelStartDate) throw new BadRequest('trip ends before it starts');
      const id = await app.loyalty.book({
        inquiryId, customerId: inq.customerId ?? undefined, observationId: req.body.observationId ? Number(req.body.observationId) : undefined, supplier,
        supplierConfirmation: str(req.body.supplierConfirmation, 80) || undefined, product: str(req.body.product, 200) || undefined,
        customerTotalUsd: num(req.body.customerTotalUsd, 'customerTotalUsd'), horizonMarginUsd: num(req.body.horizonMarginUsd, 'horizonMarginUsd'),
        registeredInResortProgram: !!req.body.registeredInResortProgram, travelStartDate, travelEndDate,
        creditAppliedUsd: num(req.body.creditAppliedUsd, 'creditAppliedUsd'), escapeAppliedUsd: num(req.body.escapeAppliedUsd, 'escapeAppliedUsd'),
      }, (req as any).advisor);
      res.status(201).json({ id });
    } catch (e) { next(e); }
  });

  r.post('/bookings/:id/traveled', async (req, res, next) => {
    try {
      const end = str(req.body.travelEndDate) || undefined;
      if (end && !isValidDate(end)) throw new BadRequest('travelEndDate must be YYYY-MM-DD');
      res.json(await app.loyalty.markTraveled(Number(req.params.id), (req as any).advisor, end));
    } catch (e) { next(e); }
  });

  r.post('/bookings/:id/cancel', async (req, res, next) => {
    try { res.json(await app.loyalty.cancel(Number(req.params.id))); } catch (e) { next(e); }
  });

  // ---------- CRM ----------
  r.get('/customers', async (req, res, next) => {
    try {
      const list = await app.store.listCustomers(str(req.query.q, 100) || undefined);
      const rows = await Promise.all(list.map(async c => {
        const s = (await app.loyalty.summary(c.id))!;
        const traveled = s.bookings.filter(b => b.status === 'traveled');
        return { id: c.id, name: c.name, email: c.email, phone: c.phone, source: c.source, tier: s.status.tier.name,
          spendThisYear: s.status.spendThisYear, lifetimeSpend: traveled.reduce((x, b) => x + b.customerTotalUsd, 0),
          lifetimeMargin: traveled.reduce((x, b) => x + b.horizonMarginUsd, 0), creditUsd: s.balance.creditUsd, escapeUsd: s.balance.escapeUsd,
          trips: traveled.length, upcoming: s.bookings.filter(b => b.status === 'confirmed').length,
          lastTrip: traveled.map(b => b.travelEndDate).sort().pop() ?? null, marketingOptIn: c.marketingOptIn };
      }));
      res.json(rows);
    } catch (e) { next(e); }
  });

  r.get('/customers/:id', async (req, res, next) => {
    try {
      const s = await app.loyalty.summary(Number(req.params.id));
      if (!s) return res.status(404).json({ error: 'Not found' });
      const referredBy = s.customer.referredBy ? await app.store.getCustomer(s.customer.referredBy) : undefined;
      res.json({ ...s, referredByName: referredBy?.name ?? null });
    } catch (e) { next(e); }
  });

  r.patch('/customers/:id', async (req, res, next) => {
    try {
      const patch: Record<string, unknown> = {};
      if (req.body.notes !== undefined) patch.notes = str(req.body.notes, 5000) || null;
      if (req.body.phone !== undefined) patch.phone = str(req.body.phone, 40) || null;
      if (req.body.birthday !== undefined) {
        const b = str(req.body.birthday, 5);
        if (b && !/^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(b)) throw new BadRequest('birthday must be MM-DD');
        patch.birthday = b || null;
      }
      if (req.body.tags !== undefined) patch.tags = String(req.body.tags).split(',').map(t => t.trim()).filter(Boolean).slice(0, 20);
      const c = await app.store.updateCustomer(Number(req.params.id), patch);
      if (!c) return res.status(404).json({ error: 'Not found' });
      res.json(c);
    } catch (e) { next(e); }
  });

  r.post('/customers/:id/credit', async (req, res, next) => {
    try {
      const id = Number(req.params.id);
      if (!(await app.store.getCustomer(id))) return res.status(404).json({ error: 'Not found' });
      res.status(201).json(await app.loyalty.adjust(id, Number(req.body.amountUsd), str(req.body.note, 300), (req as any).advisor));
    } catch (e) { next(e); }
  });

  r.get('/reminders', async (_req, res, next) => {
    try { res.json(await app.loyalty.reminders()); } catch (e) { next(e); }
  });

  r.get('/outbox', async (_req, res, next) => {
    try { res.json({ providerConfigured: app.mailer.configured, messages: await app.store.listOutbox(100) }); } catch (e) { next(e); }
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

import { Router } from 'express';
import type { App } from '../app.js';
import { BadRequest, EMAIL, parseInquiry, parseTrip, str } from '../validate.js';
import { flexibleSearch } from '../brain/flex.js';
import type { PricedOption } from '../types.js';
import { DESTINATIONS } from '../connectors/suppliers.js';

/** What a customer may see of an option. Never: net fares, commission, markup or margin. */
export function customerView(o: PricedOption) {
  return {
    product: o.product, roomOrFare: o.roomOrFare, departDate: o.departDate, nights: o.nights,
    channelLabel: o.channel === 'packager' ? 'Package' : o.channel === 'consolidator' ? 'Flight' : o.channel === 'cruise_line' ? 'Cruise' : 'Booked direct',
    totalUsd: o.customerTotalUsd,
    // Air is what the customer pays for the flight (for consolidator air: net + Horizon's markup, never shown split).
    breakdown: { airUsd: Math.round((o.customerTotalUsd - o.landUsd - o.transfersUsd - o.taxesUsd - o.feesUsd) * 100) / 100,
      stayUsd: o.landUsd, transfersUsd: o.transfersUsd, taxesUsd: o.taxesUsd, feesUsd: o.feesUsd },
    included: o.included, notIncluded: o.notIncluded,
    sample: o.isSample,
  };
}

// Tiny in-memory rate limit for the public search: each search fans out to many suppliers.
const hits = new Map<string, number[]>();
function limited(ip: string, perMinute: number) {
  const now = Date.now();
  const arr = (hits.get(ip) ?? []).filter(t => now - t < 60_000);
  arr.push(now); hits.set(ip, arr);
  return arr.length > perMinute;
}

export function publicRoutes(app: App) {
  const r = Router();

  r.get('/config', (_req, res) => {
    const s = app.settings;
    res.json({
      company: { name: s.company.name, state: s.company.state, opening: s.company.opening, email: s.company.email },
      advisors: s.advisors, serviceStandard: s.serviceStandard,
      fees: { ticketingDomesticUsd: s.fees.ticketingDomesticUsd, ticketingInternationalUsd: s.fees.ticketingInternationalUsd, planningFeeUsd: s.fees.planningFeeUsd },
      destinations: DESTINATIONS,
    });
  });

  r.get('/circle', (_req, res) => res.json(app.loyalty.program()));

  r.post('/search', async (req, res, next) => {
    try {
      if (limited(req.ip ?? 'x', Number(process.env.PUBLIC_SEARCH_PER_MINUTE ?? 10))) return res.status(429).json({ error: 'Too many searches - please wait a minute.' });
      const trip = parseTrip(req.body);
      const r = await flexibleSearch(trip, app.search, app.settings, app.history, 'public');
      res.json({
        anySample: r.anySample,
        sampleNotice: r.anySample ? 'Sample pricing - confirmed by your advisor within one business day.' : null,
        // One card per resort / ship / route - the customer sees the best channel's price, not four copies.
        exact: r.exact.filter((o, i, a) => a.findIndex(x => x.product === o.product) === i).slice(0, 6).map(customerView),
        bestFlexible: r.bestFlexible ? { option: customerView(r.bestFlexible), savingUsd: r.flexibleSavingUsd, onYourDatesUsd: r.flexibleAnchorUsd, change: r.flexibleChange } : null,
        datesChecked: r.searchedDates.length,
      });
    } catch (e) { next(e); }
  });

  r.post('/inquiries', async (req, res, next) => {
    try {
      const data = parseInquiry(req.body);
      const customer = await app.loyalty.customerFor({ email: data.email, name: data.name, phone: data.phone, language: data.language,
        source: 'inquiry', referralCode: str(req.body.ref, 20) || undefined });
      const i = await app.store.createInquiry({ ...data, customerId: customer.id });
      res.status(201).json({ reference: i.reference, replyWithinBusinessHours: app.settings.serviceStandard.replyWithinBusinessHours });
    } catch (e) { next(e); }
  });

  r.post('/founding-travelers', async (req, res, next) => {
    try {
      const name = str(req.body.name, 120); const email = str(req.body.email, 200);
      if (!name) throw new BadRequest('name is required');
      if (!EMAIL.test(email)) throw new BadRequest('a valid email is required');
      const language = req.body.language === 'es' ? 'es' : 'en';
      const result = await app.store.addFoundingTraveler({ name, email, interest: str(req.body.interest, 200) || undefined, language });
      await app.loyalty.customerFor({ email, name, language, source: 'founding', marketingOptIn: true, referralCode: str(req.body.ref, 20) || undefined });
      res.status(result === 'added' ? 201 : 200).json({ ok: true, alreadyOnList: result === 'exists' });
    } catch (e) { next(e); }
  });

  return r;
}

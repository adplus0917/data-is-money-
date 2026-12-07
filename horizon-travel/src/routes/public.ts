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

  // Ask Horizon: plain-words questions. Parses destination / dates / party size,
  // runs the same Brain search as /search when it can, and (with name + email)
  // saves the question as an inquiry so Olga or Jennifer can follow up in the desk.
  r.post('/ask', async (req, res, next) => {
    try {
      if (limited(req.ip ?? 'x', Number(process.env.PUBLIC_SEARCH_PER_MINUTE ?? 10))) return res.status(429).json({ error: 'Too many questions - please wait a minute.' });
      const q = str(req.body.question, 1000);
      if (!q) throw new BadRequest('question is required');
      const lang = str(req.body.language) === 'es' ? 'es' : 'en';
      const low = q.toLowerCase();
      const destCode = /punta cana|\bpuj\b|dominican/.test(low) ? 'PUJ'
        : /canc[uú]n|riviera maya|tulum|\bcun\b/.test(low) ? 'CUN' : null;
      const destName = destCode === 'PUJ' ? 'Punta Cana' : destCode === 'CUN' ? 'Cancun / Riviera Maya' : null;
      const isJet = /private jet|charter|jet card/.test(low);
      const isCruise = /cruise|ship|sailing/.test(low);
      const service = isJet ? 'jet' : isCruise ? 'cruise' : destCode ? 'package' : 'package';
      const origin = /from tampa|\btpa\b/.test(low) ? 'TPA' : /from miami|\bmia\b/.test(low) ? 'MIA'
        : /from orlando|\bmco\b/.test(low) ? 'MCO' : /from new york|\bjfk\b/.test(low) ? 'JFK' : 'TPA';
      const MONTHS = ['january','february','march','april','may','june','july','august','september','october','november','december'];
      const now = new Date();
      let depart = new Date(now.getTime() + 60 * 86400_000);
      const mi = MONTHS.findIndex(m => low.includes(m));
      if (mi >= 0) {
        const dayM = low.match(new RegExp(MONTHS[mi] + '\\s+(\\d{1,2})'));
        const day = dayM ? Math.min(28, Math.max(1, Number(dayM[1]))) : 15;
        let cand = new Date(Date.UTC(now.getUTCFullYear(), mi, day));
        if (cand.getTime() < now.getTime() + 14 * 86400_000) cand = new Date(Date.UTC(now.getUTCFullYear() + 1, mi, day));
        depart = cand;
      }
      const departDate = depart.toISOString().slice(0, 10);
      const nightsM = low.match(/(\d{1,2})\s*(nights?|days?)/);
      const nights = nightsM ? Math.max(1, Math.min(30, Number(nightsM[1]) - (nightsM[2].startsWith('day') ? 1 : 0))) : 7;
      const adultsM = low.match(/(\d)\s*(?:adults?|people|travelers|travellers|guests|persons)/);
      const adults = adultsM ? Math.max(1, Math.min(9, Number(adultsM[1]))) : 2;
      const kidsM = low.match(/(\d)\s*(?:kids?|children|child)/);
      const children = kidsM ? Math.min(8, Number(kidsM[1])) : 0;
      const budgetM = low.replace(/,/g, '').match(/\$\s?(\d{3,6})/);
      const budget = budgetM ? Number(budgetM[1]) : null;

      let options: ReturnType<typeof customerView>[] = [];
      let anySample = false;
      if (destCode && !isJet) {
        const trip = parseTrip({ kind: isCruise ? 'cruise' : 'package', origin, destination: destCode, departDate, nights, adults, children, flexibility: '7' });
        const r = await flexibleSearch(trip, app.search, app.settings, app.history, 'public');
        anySample = r.anySample;
        options = r.exact.filter((o, i, a) => a.findIndex(x => x.product === o.product) === i).slice(0, 3).map(customerView);
      }

      // Save as an inquiry when the visitor gave us a way to answer them.
      let reference: string | null = null;
      const name = str(req.body.name, 120), email = str(req.body.email, 200);
      if (name && EMAIL.test(email)) {
        try {
          const data = parseInquiry({ name, email, service, destination: destName ?? undefined, departDate: destCode ? departDate : undefined,
            adults, children, language: lang, notes: 'Asked on the homepage: ' + q, ref: req.body.ref });
          const customer = await app.loyalty.customerFor({ email: data.email, name: data.name, phone: data.phone, language: data.language,
            source: 'inquiry', referralCode: str(req.body.ref, 20) || undefined });
          const i = await app.store.createInquiry({ ...data, customerId: customer.id });
          reference = i.reference;
        } catch { /* a bad contact field should never cost the visitor their answer */ }
      }

      const money = (n: number) => '$' + Math.round(n).toLocaleString('en-US');
      let answer: string;
      if (options.length) {
        const best = options.reduce((a, b) => (b.totalUsd < a.totalUsd ? b : a));
        answer = lang === 'es'
          ? `Esto encontré para ${destName}: la mejor opción ahora es ${best.product} por ${money(best.totalUsd)} para ${adults} adulto(s), ${nights} noches, saliendo alrededor del ${departDate} desde ${origin}. Abajo están las mejores opciones con el desglose completo.${anySample ? ' Los precios son de muestra hasta que un asesor los confirme, normalmente en un día hábil.' : ''}${budget && best.totalUsd > budget ? ` Queda por encima del presupuesto de ${money(budget)} que mencionó - un asesor puede buscar cómo bajarlo.` : ''}${reference ? ` Guardé su pregunta para Olga y Jennifer - su referencia es ${reference}.` : ' Deje su nombre y correo y Olga o Jennifer lo retoman personalmente.'}`
          : `Here is what I found for ${destName}: the best option right now is ${best.product} at ${money(best.totalUsd)} for ${adults} adult(s), ${nights} nights, leaving around ${departDate} from ${origin}. The top options are below with the full breakdown.${anySample ? ' Prices are sample pricing until an advisor confirms them - usually within one business day.' : ''}${budget && best.totalUsd > budget ? ` That is above the ${money(budget)} budget you mentioned - an advisor can look for ways to bring it down.` : ''}${reference ? ` I saved your question for Olga and Jennifer - your reference is ${reference}.` : ' Leave your name and email with the question and Olga or Jennifer will pick it up personally.'}`;
      } else if (isJet) {
        answer = lang === 'es'
          ? `Los jets privados se cotizan por viaje: ruta, fechas y cuántos vuelan. Cuéntenos de dónde a dónde y cuándo, y le devolvemos un precio en palabras claras - a menudo más cerca de primera clase de lo que se piensa para un grupo de 6 a 8.${reference ? ` Guardé su pregunta - su referencia es ${reference}.` : ' Deje su nombre y correo y un asesor le responde.'}`
          : `Private jets are priced per trip: the route, the dates and how many are flying. Tell us from where to where, and when, and we come back with one price in plain English - often closer to first class than people expect for a group of 6 to 8.${reference ? ` I saved your question - your reference is ${reference}.` : ' Leave your name and email and an advisor will answer.'}`;
      } else {
        answer = lang === 'es'
          ? `Puedo buscar precios en vivo hoy para Punta Cana y Cancún / Riviera Maya, y Olga y Jennifer planean cruceros, estadías y jets privados a casi cualquier lugar. Dígame el destino - y si puede, las fechas, cuántos viajan y un presupuesto - y le respondo con opciones reales.${reference ? ` Guardé su pregunta - su referencia es ${reference}.` : ''}`
          : `I can search live pricing today for Punta Cana and Cancun / Riviera Maya, and Olga and Jennifer plan cruises, stays and private jets almost anywhere. Tell me the destination - and if you can, the dates, how many are traveling and a budget - and I will answer with real options.${reference ? ` I saved your question for them - your reference is ${reference}.` : ''}`;
      }
      res.json({ answer, options, anySample, reference });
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

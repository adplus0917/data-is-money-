// 63 — Rentals: AI-assisted property management for single-family homes and multifamily buildings.
//
// Miguel, Dec 3 2026: "a new AI property management software ... for multifamily rentals and houses,
// all working together." The pattern is the market leader's (one platform, one login, a portal per
// role -- manager, resident, owner, vendor -- and AI agents across leasing, maintenance and the books).
// Nothing of any other company's brand or words is used.
//
// It works with the rest of BuildToKey:
//   - a house built on the platform can become a rental: the property links to its Home Record, so a
//     repair request is first checked against the builder's warranty (module 44's coverage answer)
//     and can be sent there instead of paid for;
//   - repairs go to the same plugged-in trades (module 41's services, skill-matched), paid at the
//     standing split when a price is agreed (core/payments) -- BuildToKey never holds the money;
//   - the rent roll is the DSCR lender's input (module 39 lending), exported as it stands.
//
// Rules:
//   - The owner or manager sets every rent, fee and deposit. The agent never proposes a rent number.
//   - BuildToKey never holds rent or deposits: payments are recorded from the processor or by the
//     manager; the ledger is append-only (database triggers).
//   - Fair housing: every applicant is judged on the listing's written criteria, the same for all; a
//     denial cites the criterion and, when a screening report was used, records the adverse-action
//     notice. The leasing reply drafter answers only from the listing's facts and declines questions
//     about who lives nearby or any protected characteristic.
//   - Deposit deadlines follow the state's statute where one is loaded with its citation (Florida,
//     Fla. Stat. 83.49); elsewhere the deadline says "no rule loaded" -- never a guess.
//   - The agent proposes; a person sends, approves, denies, assigns and signs.
//
// Dec 3 2026 completion pass (from Miguel's gap review of this upload): the lead's working life
// (status flow, bookable tours, a message thread with a real send path through core/notify,
// conversion to an application with the applicant's own consent), the renewal answer (accepting
// extends the lease and stages the owner's rent from the renewal term), a notice to vacate that
// moves the unit to "notice", move-in/move-out inspections with photo evidence, the first rung of
// the delinquency ladder (Florida's pay-or-vacate notice, Fla. Stat. 83.56 — no rule loaded, no
// notice generated), the warranty round trip closing back onto the request, a portfolio statement
// the Personal CFO hub reads, and the admin tenant guard on property creation.
//
// Dec 4 2026 finish pass (G-4..G-7): rent money now POSTS into the Personal CFO journal
// (module 27's double-entry books, idempotently, as each rent-ledger entry lands — charges
// and late fees as receivable/revenue, payments as cash/receivable, credits reversing
// revenue; deposits are never income and never post); the Home Record LEARNS the rental
// happened (lease started/ended, repair completed, warranty sent/closed are written onto
// the linked home's tamper-evident record via appendHomeEvent); and the warranty round
// trip closes on READ as well as on the manager's sync call — a request list read syncs
// any sent_to_warranty request whose ticket the desk has closed, so the resident is
// never left watching "sent to warranty" forever. The staff-side rentals console (G-4)
// lives in module 49-admin (/admin/rentals).

import { randomBytes } from 'node:crypto';
import { all, one, run, tx } from '../core/db.ts';
import { App, BUILDER_ROLES, MANAGER_ROLES, HttpError, RawResponse, bad, forbidden, need, newApiKey, newId, now, requireFields, sha256 } from '../core/http.ts';
import { appendHomeEvent, assertTenantHasBlob, readBlob } from '../core/repo.ts';
import { post as postJournal } from './27-accounting.ts';
import { checkPassword, createSession, setPassword } from '../core/session.ts';
import { chargeWithSplit } from '../core/payments.ts';
import { sendEmail } from '../core/notify.ts';
import { createSignatureRequest, latestEsignForRef, refreshSignatureRequest } from '../core/esign.ts';
import { grantConsent } from './08-accounts.ts';
import { serviceForCategory } from './41-warranty-service.ts';
import { coverageFor, enrichClaimAtIntake, TROUBLESHOOT } from './44-warranty-desk.ts';

const isDate = (s: unknown) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));
const today = () => now().slice(0, 10);
const txt = (v: unknown, n: number) => (v == null || v === '' ? null : String(v).slice(0, n));
const cents = (v: unknown, k: string) => { if (!Number.isSafeInteger(v) || (v as number) < 0) throw bad(`${k} must be whole cents`); return v as number; };
const addDays = (d: string, n: number) => new Date(Date.parse(d) + n * 864e5).toISOString().slice(0, 10);
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
const isManagerRole = (auth: any) => auth.isAdmin || BUILDER_ROLES.includes(auth.role) || MANAGER_ROLES.includes(auth.role);

// The companies this account runs rentals for (Dec 17 2026, Miguel's order:
// property management is its own company kind, not a corner of a builder):
// its own company when it holds a manager-side role there, plus every
// company where it holds a team seat (tenant_members — module 65 writes
// those when a PM company invites its team). A property also names its
// managing company in its record (managerTenantId) when the owner handed
// the property over — the predicate below covers both directions.
export function managerTenantIds(db: any, auth: any): string[] {
  const ids = new Set<string>();
  if (!auth.isAdmin && (BUILDER_ROLES.includes(auth.role) || MANAGER_ROLES.includes(auth.role))) ids.add(auth.tenantId);
  if (auth.accountId) for (const r of all(db, "SELECT tenant_id FROM tenant_members WHERE account_id = ? AND role IN ('manager_owner','manager_staff')", auth.accountId)) ids.add(r.tenant_id);
  return [...ids];
}
const managedPred = (ids: string[]) => ids.length
  ? `(p.tenant_id IN (${ids.map(() => '?').join(',')}) OR json_extract(p.json,'$.managerTenantId') IN (${ids.map(() => '?').join(',')}))`
  : '(1 = 0)';
const managedArgs = (ids: string[]) => [...ids, ...ids];
// Manager-side gates accept a team seat as well as a manager-side home role:
// a staffer whose one account lives elsewhere still runs the desk for the
// company that seated them.
const canManage = (db: any, auth: any) => isManagerRole(auth) || managerTenantIds(db, auth).length > 0;

// ---------------- state deposit rules (cited, or "no rule loaded") ----------------
// ---------------- nonpayment notice rules (cited, or "no rule loaded") ----------------
export const NOTICE_RULES: Record<string, { payOrVacateBusinessDays: number; citation: string }> = {
  FL: { payOrVacateBusinessDays: 3, citation: 'Fla. Stat. § 83.56(3): the resident has three business days after service of the notice to pay or vacate, excluding Saturdays, Sundays and legal holidays. No holiday table is loaded — confirm holiday counting with counsel before filing.' },
};
const addBusinessDays = (d: string, n: number) => { let cur = d, left = n; while (left > 0) { cur = addDays(cur, 1); const wd = new Date(`${cur}T12:00:00Z`).getUTCDay(); if (wd !== 0 && wd !== 6) left--; } return cur; };

export const DEPOSIT_RULES: Record<string, { returnNoClaimDays: number; claimNoticeDays: number; objectionDays: number; remitAfterNoticeDays: number; holdingNoticeDays: number; holdingNoticeMinUnits: number; citation: string }> = {
  FL: { returnNoClaimDays: 15, claimNoticeDays: 30, objectionDays: 15, remitAfterNoticeDays: 30, holdingNoticeDays: 30, holdingNoticeMinUnits: 5,
    citation: 'Fla. Stat. § 83.49(2)–(3): written notice of how the deposit is held within 30 days of receipt (landlords renting 5+ units); after move-out, return within 15 days if no claim; a claim notice by certified mail within 30 days; the tenant has 15 days to object; the balance is remitted within 30 days of the notice.' },
};

// ---------------- access ----------------
export type RentalRole = 'manager' | 'owner' | 'resident' | 'vendor';
function propertyOf(db: any, id: string) { const r = need(one(db, 'SELECT * FROM rental_properties WHERE id = ?', id), 'Property'); return { ...r, d: JSON.parse(r.json) }; }
export function rentalRole(db: any, auth: any, propertyId: string): RentalRole | null {
  const p = one(db, 'SELECT tenant_id, json FROM rental_properties WHERE id = ?', propertyId);
  if (!p) return null;
  if (auth.isAdmin) return 'manager';
  const mine = managerTenantIds(db, auth);
  let mgrTenant: string | null = null;
  try { mgrTenant = JSON.parse(p.json).managerTenantId ?? null; } catch { /* a property record always parses */ }
  if (mine.includes(p.tenant_id) || (mgrTenant !== null && mine.includes(mgrTenant))) return 'manager';
  const m = all(db, 'SELECT role FROM rental_members WHERE property_id = ? AND account_id = ?', propertyId, auth.accountId).map((r) => r.role);
  if (m.includes('owner')) return 'owner';
  if (m.includes('resident')) return 'resident';
  if (one(db, "SELECT 1 FROM rental_requests WHERE property_id = ? AND json_extract(json,'$.vendorTenantId') = ?", propertyId, auth.tenantId)) return 'vendor';
  return null;
}
function need_(db: any, auth: any, propertyId: string, allowed: RentalRole[]) {
  const r = rentalRole(db, auth, propertyId);
  if (!r) throw new HttpError(404, 'Property not found');
  if (!allowed.includes(r)) throw forbidden();
  return r;
}
const myLeaseIds = (db: any, accountId: string) => all(db, "SELECT lease_id FROM rental_members WHERE account_id = ? AND role = 'resident' AND lease_id IS NOT NULL", accountId).map((r) => r.lease_id);

// ---------------- the ledger ----------------
function post(db: any, leaseId: string, kind: string, amount: number, by: string, extra: { period?: string | null; memo?: string | null; ref?: string | null } = {}) {
  const r = run(db, 'INSERT INTO rent_ledger (lease_id, kind, amount_cents, period, memo, ref, at, by) VALUES (?,?,?,?,?,?,?,?)', leaseId, kind, amount, extra.period ?? null, extra.memo ?? null, extra.ref ?? null, now(), by);
  mirrorRentToJournal(db, leaseId, kind, amount, Number((r as any).lastInsertRowid));
}

// G-5 — Rent money reaches the Personal CFO hub: every rent-ledger entry that is income
// or a collection mirrors into module 27's double-entry journal for the property's
// company, so the owner's rent sits beside the rest of their money in the CFO books
// (readable at /ledger/journal and /ledger/trial-balance). Idempotent per ledger row:
// the journal carries ref_kind rental_* + ref_id rent_ledger:<id>, and a row already
// mirrored is never posted twice. Deposits never post — they are the resident's money
// held by the owner, not income, and BuildToKey never holds them.
const JOURNAL_FOR: Record<string, { refKind: string; debit: string; credit: string }> = {
  charge: { refKind: 'rental_charge', debit: 'Accounts Receivable', credit: 'Revenue' },
  late_fee: { refKind: 'rental_charge', debit: 'Accounts Receivable', credit: 'Revenue' },
  payment: { refKind: 'rental_payment', debit: 'Cash', credit: 'Accounts Receivable' },
  credit: { refKind: 'rental_credit', debit: 'Revenue', credit: 'Accounts Receivable' },
};
export function mirrorRentToJournal(db: any, leaseId: string, kind: string, amountCents: number, ledgerRowId: number) {
  const m = JOURNAL_FOR[kind];
  if (!m || !(amountCents > 0)) return null;
  const refId = `rent_ledger:${ledgerRowId}`;
  if (one(db, 'SELECT 1 FROM journal WHERE ref_kind = ? AND ref_id = ?', m.refKind, refId)) return null;
  const prop = one(db, 'SELECT p.tenant_id FROM leases l JOIN rental_properties p ON p.id = l.property_id WHERE l.id = ?', leaseId);
  if (!prop) return null;
  return postJournal(db, prop.tenant_id, null, [
    { account: m.debit as any, debit: amountCents, memo: `Rent ${kind} — lease ${leaseId}` },
    { account: m.credit as any, credit: amountCents, memo: `Rent ${kind} — lease ${leaseId}` },
  ], m.refKind, refId);
}

// G-6 — The Home Record learns the rental happened: lease start/end, a completed
// repair, and the warranty send/close are written onto the linked home's lifetime
// record (module 19's tamper-evident chain), verified, by the rentals hub.
function noteHome(db: any, propertyId: string, type: string, data: Record<string, unknown>, actor: string) {
  const p = one(db, 'SELECT json FROM rental_properties WHERE id = ?', propertyId);
  const homeId = p ? JSON.parse(p.json).homeId : null;
  if (!homeId || !one(db, 'SELECT 1 FROM home_records WHERE id = ?', homeId)) return null;
  return appendHomeEvent(db, homeId, type, data, actor, true);
}
export function balanceOf(db: any, leaseId: string) {
  const r = one(db, `SELECT
    COALESCE(SUM(CASE WHEN kind IN ('charge','late_fee') THEN amount_cents END),0) AS owed,
    COALESCE(SUM(CASE WHEN kind IN ('payment','credit') THEN amount_cents END),0) AS paid,
    COALESCE(SUM(CASE WHEN kind = 'deposit_received' THEN amount_cents END),0) - COALESCE(SUM(CASE WHEN kind IN ('deposit_returned','deposit_claim') THEN amount_cents END),0) AS deposit
    FROM rent_ledger WHERE lease_id = ?`, leaseId);
  // Defects #33/#36 (Adriana Ortega, Dec 18 2026): the four money kinds are
  // reported separately — charges, payments, balance, deposit held — and the
  // balance carries its state. A lease with nothing charged yet reads
  // 'no_charges', never "paid": a $0 balance used to display as paid-up even
  // when the tenant had paid nothing and no charge had ever posted.
  const balanceCents = r.owed - r.paid;
  return { balanceCents, depositHeldCents: r.deposit, chargedCents: r.owed, paymentsCents: r.paid,
    balanceState: balanceCents > 0 ? 'due' : (r.owed > 0 ? 'paid' : 'no_charges') };
}
const leaseOf = (db: any, id: string) => { const r = need(one(db, 'SELECT * FROM leases WHERE id = ?', id), 'Lease'); return { ...r, d: JSON.parse(r.json) }; };
const leaseView = (db: any, r: any) => ({ id: r.id, unitId: r.unit_id, propertyId: r.property_id, status: r.status, ...(r.d ?? JSON.parse(r.json)), ...balanceOf(db, r.id) });

/** Rent charges for the period on or before asOf, and late fees past the grace days -- each once. */
export function runCharges(db: any, tenantId: string | string[], asOf: string, by: string) {
  const ids = Array.isArray(tenantId) ? tenantId : [tenantId];
  const posted: any[] = [];
  for (const r of all(db, `SELECT l.* FROM leases l JOIN rental_properties p ON p.id = l.property_id WHERE ${managedPred(ids)} AND l.status = 'active'`, ...managedArgs(ids))) {
    const d = JSON.parse(r.json);
    if (asOf < d.startOn || (d.endOn && asOf > d.endOn)) continue;
    const period = asOf.slice(0, 7);
    const due = `${period}-${String(d.dueDay).padStart(2, '0')}`;
    // An accepted renewal's rent applies from the renewal term's first month (see the renewal/respond route).
    const rentCents = d.nextRentCents && d.rentChangesOn && period >= String(d.rentChangesOn).slice(0, 7) ? d.nextRentCents : d.rentCents;
    if (asOf >= due && !one(db, "SELECT 1 FROM rent_ledger WHERE lease_id = ? AND kind = 'charge' AND period = ?", r.id, period)) {
      post(db, r.id, 'charge', rentCents, by, { period, memo: `Rent ${period}` }); posted.push({ leaseId: r.id, kind: 'charge', period });
    }
    if (d.lateFee && asOf > addDays(due, d.lateFee.graceDays) && balanceOf(db, r.id).balanceCents > 0 && !one(db, "SELECT 1 FROM rent_ledger WHERE lease_id = ? AND kind = 'late_fee' AND period = ?", r.id, period)) {
      post(db, r.id, 'late_fee', d.lateFee.amountCents, by, { period, memo: `Late fee ${period} (per the lease)` }); posted.push({ leaseId: r.id, kind: 'late_fee', period });
    }
  }
  return posted;
}

/** Every date the manager must not miss, read off the records. */
export function deadlines(db: any, tenantId: string | string[], asOf: string) {
  const ids = Array.isArray(tenantId) ? tenantId : [tenantId];
  const out: any[] = [];
  const managedUnits = Number(one(db, `SELECT COUNT(*) AS n FROM rental_units u JOIN rental_properties p ON p.id = u.property_id WHERE ${managedPred(ids)}`, ...managedArgs(ids)).n);
  for (const r of all(db, `SELECT l.*, p.json AS pjson FROM leases l JOIN rental_properties p ON p.id = l.property_id WHERE ${managedPred(ids)}`, ...managedArgs(ids))) {
    const d = JSON.parse(r.json), pd = JSON.parse(r.pjson);
    const rule = DEPOSIT_RULES[String(pd.state ?? '').toUpperCase()] ?? null;
    const nrule = NOTICE_RULES[String(pd.state ?? '').toUpperCase()] ?? null;
    const push = (kind: string, dueOn: string | null, what: string, cite?: string) => out.push({ leaseId: r.id, propertyId: r.property_id, unit: d.unitLabel, kind, dueOn, what, overdue: !!dueOn && dueOn < asOf, rule: cite ?? (rule ? rule.citation : 'No deposit rule loaded for this state — confirm the deadline with local law.') });
    if (r.status === 'active') {
      for (const n of d.notices ?? []) if (n.kind === 'pay_or_vacate') push('pay_or_vacate', n.payOrVacateBy, `Pay-or-vacate notice served ${n.servedOn} for $${(n.amountCents / 100).toLocaleString('en-US')} — pay or vacate by ${n.payOrVacateBy}`, nrule ? nrule.citation : 'No notice rule loaded for this state — confirm the deadline with local law.');
      if (d.endOn) { const left = daysBetween(asOf, d.endOn); if (left >= 0 && left <= 90 && !d.renewal) push('lease_ending', d.endOn, `Lease ends in ${left} days — decide on renewal`); }
      const dep = d.deposit;
      if (dep?.receivedOn && !dep.holdingNoticeOn && rule && managedUnits >= rule.holdingNoticeMinUnits) push('deposit_holding_notice', addDays(dep.receivedOn, rule.holdingNoticeDays), 'Send the written notice of how the deposit is held');
    } else if (d.moveOut && balanceOf(db, r.id).depositHeldCents > 0) {
      const mo = d.moveOut.on;
      if (d.depositClaim?.noticeOn) {
        if (rule) push('deposit_remit_balance', addDays(d.depositClaim.noticeOn, rule.remitAfterNoticeDays), `Objection window ends ${addDays(d.depositClaim.noticeOn, rule.objectionDays)}; remit the balance`);
        else push('deposit_remit_balance', null, 'Remit the deposit balance');
      } else if (rule) {
        push('deposit_return_or_claim', addDays(mo, rule.returnNoClaimDays), `Return the deposit (no claim) by ${addDays(mo, rule.returnNoClaimDays)}, or send a claim notice by ${addDays(mo, rule.claimNoticeDays)}`);
      } else push('deposit_return_or_claim', null, 'Return the deposit or send a claim notice');
    }
  }
  return out.sort((a, b) => String(a.dueOn ?? '9999').localeCompare(String(b.dueOn ?? '9999')));
}

// ---------------- the agent: proposals only ----------------
const EMERGENCY = /\b(gas|smell of gas|fire|smoke|flood|flooding|burst|sewage|no water|sparks?|sparking|electrical burning|no heat|ceiling (?:fell|collapse)|carbon monoxide|co alarm)\b/i;
export function triage(text: string) {
  const emergency = EMERGENCY.test(text);
  return { urgency: emergency ? 'emergency' : 'routine', basis: emergency ? 'The words used point to a possible emergency — call it in now; a person confirms.' : 'No emergency words found — a person confirms.' };
}

const FH_DECLINE = /\b(race|racial|religio\w*|church|mosque|synagogue|national origin|immigra\w*|ethnic\w*|families with kids|children|kids|family status|famil\w* only|single (?:men|women)|disab\w*|wheelchair|handicap\w*|sex|gender|pregnan\w*|who lives|what kind of people|demographic\w*|safe neighbo\w*|good neighbo\w*|crime|diverse|diversity|english[- ]speaking|age of (?:tenants|residents))\b/i;

/** A leasing reply drafted only from the listing's own facts. It never sends; a person sends it. */
export function replyDraft(listing: any, unit: any, question: string) {
  const q = String(question ?? '');
  const lines: string[] = [];
  if (FH_DECLINE.test(q)) {
    lines.push('Thanks for your interest. We can’t describe who lives in the building or the neighborhood, or answer questions about protected characteristics — every applicant is treated the same under fair housing law.');
    lines.push('We’re glad to share the home’s facts, the application criteria, and to set up a tour so you can see the area yourself.');
    return { draft: lines.join(' '), guarded: true, sent: false, note: 'Fair-housing guard: the question touched who lives nearby or a protected characteristic, so the draft answers only with facts and criteria.' };
  }
  const facts: string[] = [];
  if (unit.beds != null) facts.push(`${unit.beds} bed`); if (unit.baths != null) facts.push(`${unit.baths} bath`); if (unit.sqft) facts.push(`${unit.sqft} sq ft`);
  lines.push(`Thanks for asking about ${listing.title ?? unit.label}.`);
  if (facts.length) lines.push(`It is ${facts.join(', ')}.`);
  if (/rent|price|cost|how much/i.test(q)) lines.push(listing.askingRentCents ? `The asking rent is $${(listing.askingRentCents / 100).toLocaleString('en-US')} a month, set by the owner.` : 'The owner has not posted the rent yet.');
  if (/avail|move|when/i.test(q)) lines.push(listing.availableOn ? `It is available ${listing.availableOn}.` : 'The available date is not set yet.');
  if (/pet|dog|cat/i.test(q)) lines.push(listing.pets ? `Pets: ${listing.pets}.` : 'The pet policy is not posted yet — I’ll check with the owner.');
  if (/qualif|require|credit|income|criteria|apply/i.test(q)) lines.push(listing.criteria ? `The written application criteria, the same for every applicant: ${listing.criteria}` : 'The written application criteria will be shared before you apply.');
  lines.push('Would you like to set up a tour?');
  return { draft: lines.join(' '), guarded: false, sent: false, note: 'Drafted from the listing’s own facts. A person reviews and sends it.' };
}

export function mount(app: App) {
  // ======================= properties and units =======================
  app.post('/rentals/properties', 'any', (c) => {
    if (!canManage(c.db, c.auth)) throw forbidden();
    requireFields(c.body, ['kind', 'name', 'address', 'state']);
    if (!['single_family', 'multifamily'].includes(c.body.kind)) throw bad('kind is single_family or multifamily');
    const state = String(c.body.state).toUpperCase();
    if (!/^[A-Z]{2}$/.test(state)) throw bad('state is the two-letter code');
    let homeId: string | null = null;
    if (c.body.homeId) {
      // A house built on BuildToKey: link its Home Record (same builder) so repairs check the warranty first.
      const h = need(one(c.db, 'SELECT id, tenant_id FROM home_records WHERE id = ?', String(c.body.homeId)), 'Home Record');
      if (h.tenant_id !== c.auth.tenantId && !c.auth.isAdmin) throw new HttpError(403, 'Link a Home Record of your own company');
      homeId = h.id;
    }
    const id = newId('rp');
    let tenantId: string;
    if (c.auth.isAdmin) {
      tenantId = String(c.body.tenantId ?? '');
    } else {
      // The property lands on a company the caller manages: their own, or the
      // one whose team seat they hold (named in the body when it is not home).
      const mine = managerTenantIds(c.db, c.auth);
      const want = c.body.tenantId ? String(c.body.tenantId) : null;
      if (want && !mine.includes(want)) throw new HttpError(403, 'That company is not yours to add property to');
      tenantId = want ?? (mine.includes(c.auth.tenantId) ? c.auth.tenantId : (mine.length === 1 ? mine[0] : ''));
      if (!tenantId) throw bad('Say which of your companies this property belongs to (tenantId)');
    }
    if (!tenantId) throw bad('tenantId is required when an admin creates a property for a company');
    // The managing company, when it differs from the owning one: a builder
    // hands a property to a property-management company, which then runs it
    // from its own desk. A management company adding its own property
    // manages it by definition.
    let managerTenantId: string | null = null;
    if (c.body.managerTenantId) {
      const mt = need(one(c.db, 'SELECT id, kind FROM tenants WHERE id = ?', String(c.body.managerTenantId)), 'Managing company');
      if (mt.kind !== 'management') throw bad('managerTenantId must be a property-management company');
      managerTenantId = mt.id;
    } else if (one(c.db, 'SELECT kind FROM tenants WHERE id = ?', tenantId)?.kind === 'management') {
      managerTenantId = tenantId;
    }
    // Defect #32 (Adriana Ortega, Dec 18 2026): the property form had no city
    // field, and nothing tied the typed address to its place on a map. City
    // and ZIP are stored fields now, and propertyView carries a map link for
    // the full address so a person verifies the location in one click.
    const d = { name: txt(c.body.name, 120), address: txt(c.body.address, 200), city: txt(c.body.city, 80), zip: txt(c.body.zip, 12), state, homeId, managerTenantId, notes: txt(c.body.notes, 1000) };
    tx(c.db, () => {
      run(c.db, 'INSERT INTO rental_properties (id, tenant_id, kind, json, created_at) VALUES (?,?,?,?,?)', id, tenantId, c.body.kind, JSON.stringify(d), now());
      // A house is one unit; a building gets its units listed.
      const units = c.body.kind === 'single_family' ? [{ label: 'Home', beds: c.body.beds, baths: c.body.baths, sqft: c.body.sqft }] : (Array.isArray(c.body.units) ? c.body.units : []);
      for (const u of units.slice(0, 2000)) addUnit(c.db, id, u);
    });
    return propertyView(c.db, id);
  });

  const addUnit = (db: any, propertyId: string, u: any) => {
    if (!u?.label) throw bad('Each unit needs a label, e.g. 101');
    const d = { beds: Number.isFinite(u.beds) ? u.beds : null, baths: Number.isFinite(u.baths) ? u.baths : null, sqft: Number.isFinite(u.sqft) ? Math.round(u.sqft) : null };
    run(db, 'INSERT INTO rental_units (id, property_id, label, json, status, status_since) VALUES (?,?,?,?,?,?)', newId('ru'), propertyId, String(u.label).slice(0, 30), JSON.stringify(d), 'vacant', today());
  };
  const propertyView = (db: any, id: string) => {
    const p = propertyOf(db, id);
    const units = all(db, 'SELECT * FROM rental_units WHERE property_id = ? ORDER BY label', id).map((u) => ({ id: u.id, label: u.label, status: u.status, statusSince: u.status_since, ...JSON.parse(u.json) }));
    const occ = units.filter((u) => u.status === 'occupied' || u.status === 'notice').length;
    const where = [p.d.address, p.d.city, `${p.d.state ?? ''} ${p.d.zip ?? ''}`.trim()].filter(Boolean).join(', ');
    return { id: p.id, kind: p.kind, ...p.d, mapUrl: where ? `https://www.google.com/maps/search/${encodeURIComponent(where)}` : null, units, unitCount: units.length, occupied: occ, occupancyPct: units.length ? Math.round((occ / units.length) * 1000) / 10 : null };
  };

  app.post('/rentals/properties/:id/units', 'any', (c) => {
    need_(c.db, c.auth, c.params[0], ['manager']);
    if (propertyOf(c.db, c.params[0]).kind !== 'multifamily') throw new HttpError(409, 'A single-family property is one unit');
    try { addUnit(c.db, c.params[0], c.body); } catch (e: any) { if (/UNIQUE/.test(e.message)) throw new HttpError(409, 'That unit label is already used'); throw e; }
    return propertyView(c.db, c.params[0]);
  });

  app.get('/rentals/properties', 'any', (c) => {
    const mine = managerTenantIds(c.db, c.auth);
    const ids = mine.length ? all(c.db, `SELECT p.id FROM rental_properties p WHERE ${managedPred(mine)} ORDER BY p.created_at`, ...managedArgs(mine)).map((r) => r.id)
      : all(c.db, 'SELECT DISTINCT property_id AS id FROM rental_members WHERE account_id = ?', c.auth.accountId).map((r) => r.id);
    return { properties: ids.map((id) => ({ ...propertyView(c.db, id), myRole: rentalRole(c.db, c.auth, id) })) };
  });
  app.get('/rentals/properties/:id', 'any', (c) => { need_(c.db, c.auth, c.params[0], ['manager', 'owner']); return propertyView(c.db, c.params[0]); });

  // ======================= community announcements (Defect #49) =======================
  // Defect #49 (Adriana Ortega, Dec 23 2026): there was no announcements or
  // alerts section anywhere — a holiday office closure had nowhere to go.
  // Announcements belong to ONE property: its manager posts them, and only
  // that property's residents (and its owner) read them.
  const announcementView = (r: any) => ({ id: r.id, propertyId: r.property_id, createdAt: r.created_at, ...JSON.parse(r.json) });

  app.post('/rentals/properties/:id/announcements', 'any', (c) => {
    need_(c.db, c.auth, c.params[0], ['manager']);
    requireFields(c.body, ['title', 'body']);
    const kind = c.body.kind ?? 'announcement';
    if (!['announcement', 'alert'].includes(kind)) throw bad('kind is announcement or alert');
    if (c.body.expiresOn && !isDate(c.body.expiresOn)) throw bad('expiresOn must be YYYY-MM-DD');
    const d = { title: txt(c.body.title, 160), body: txt(c.body.body, 3000), kind, expiresOn: c.body.expiresOn ?? null, by: c.auth.accountId };
    const id = newId('ann');
    run(c.db, 'INSERT INTO rental_announcements (id, property_id, json, created_at) VALUES (?,?,?,?)', id, c.params[0], JSON.stringify(d), now());
    return announcementView(one(c.db, 'SELECT * FROM rental_announcements WHERE id = ?', id));
  });

  app.get('/rentals/properties/:id/announcements', 'any', (c) => {
    need_(c.db, c.auth, c.params[0], ['manager', 'owner', 'resident']);
    const t = today();
    return { announcements: all(c.db, 'SELECT * FROM rental_announcements WHERE property_id = ? ORDER BY created_at DESC', c.params[0])
      .map(announcementView).map((a: any) => ({ ...a, expired: !!a.expiresOn && a.expiresOn < t })) };
  });

  app.del('/rentals/announcements/:id', 'any', (c) => {
    const r = need(one(c.db, 'SELECT * FROM rental_announcements WHERE id = ?', c.params[0]), 'Announcement');
    need_(c.db, c.auth, r.property_id, ['manager']);
    run(c.db, 'DELETE FROM rental_announcements WHERE id = ?', r.id);
    return { removed: true, id: r.id };
  });

  // ======================= HOA information (Defect #50) =======================
  // Defect #50 (Adriana Ortega, Dec 23 2026): HOA information had no home on
  // either side. It lives on the property record: the manager enters and
  // updates it once per property, and a resident reads the HOA of THEIR
  // property only — need_() already refuses anyone who is not on the
  // property, so one community's HOA never shows in another's portal.
  app.post('/rentals/properties/:id/hoa', 'any', (c) => {
    need_(c.db, c.auth, c.params[0], ['manager']);
    const p = propertyOf(c.db, c.params[0]);
    if (c.body.duesCents != null && (!Number.isSafeInteger(c.body.duesCents) || c.body.duesCents < 0)) throw bad('duesCents must be whole cents');
    if (c.body.duesPeriod != null && !['monthly', 'quarterly', 'annual'].includes(c.body.duesPeriod)) throw bad('duesPeriod is monthly, quarterly or annual');
    p.d.hoa = { name: txt(c.body.name, 160), contactName: txt(c.body.contactName, 120), email: txt(c.body.email, 200), phone: txt(c.body.phone, 40),
      website: txt(c.body.website, 300), duesCents: c.body.duesCents ?? null, duesPeriod: c.body.duesPeriod ?? null,
      rules: txt(c.body.rules, 3000), notes: txt(c.body.notes, 2000), updatedAt: now(), updatedBy: c.auth.accountId };
    run(c.db, 'UPDATE rental_properties SET json = ? WHERE id = ?', JSON.stringify(p.d), p.id);
    return { propertyId: p.id, hoa: p.d.hoa };
  });

  app.get('/rentals/properties/:id/hoa', 'any', (c) => {
    need_(c.db, c.auth, c.params[0], ['manager', 'owner', 'resident']);
    const p = propertyOf(c.db, c.params[0]);
    return { propertyId: p.id, hoa: p.d.hoa ?? null };
  });

  // ======================= invites: owners and residents =======================
  // Defect #37 (Adriana Ortega, Dec 18 2026): the invite used to be created and
  // NEVER emailed — the manager was handed a token and told to send it herself,
  // so residents received nothing and the renter side could not be tested. Now
  // creating an invite sends the email through core/notify, the delivery result
  // rides back in the response and stays readable on the invites list, and a
  // resend rotates the token and sends again. Honest-delivery rule: when no
  // mail transport is configured the email is queued in the outbox and the
  // manager is told plainly it has NOT left — never reported as sent.
  const inviteDelivery = (db: any, inviteId: string) => {
    const r = one(db, "SELECT status, provider, created_at FROM notification_outbox WHERE channel = 'email' AND body LIKE ? ORDER BY created_at DESC", `%Invite reference: ${inviteId}%`);
    return r ? { delivered: r.status === 'sent', status: r.status, provider: r.provider, at: r.created_at } : null;
  };
  const sendInviteEmail = async (db: any, inv: { id: string; email: string; role: string; property_id: string }, token: string) => {
    const p = propertyOf(db, inv.property_id);
    const body = `Hello,\n\nYou have been invited to join ${p.d.name} on BuildToKey Rentals as ${inv.role === 'resident' ? 'a resident' : 'an owner'}.\n\nOpen this link and the token is filled in for you:\nhttps://buildtokey.com/rentals/register#resident-invite=${token}\n\nThe link opens the "Join your home" form FIRST — that is your form (not the company registration above it). Set your own password there (or sign in with the password of the BuildToKey account you already have — one person keeps one account) and you land in your resident portal.\n\nIf the link does not open that form, go to https://buildtokey.com/rentals/register, scroll down to the "Join your home" box, and paste this invite token:\n\n${token}\n\nThe invite expires in 14 days.\n\nBuildToKey never holds rent or deposits; money moves through your manager's own accounts, recorded on the ledger.\n\nInvite reference: ${inv.id}`;
    return sendEmail(db, inv.email, `Your BuildToKey invitation — ${p.d.name}`, body);
  };
  const inviteView = (db: any, r: any) => ({ id: r.id, email: r.email, role: r.role, leaseId: r.lease_id, createdAt: r.created_at, expiresAt: r.expires_at, acceptedAt: r.accepted_at, delivery: inviteDelivery(db, r.id) });

  app.post('/rentals/properties/:id/invites', 'any', async (c) => {
    need_(c.db, c.auth, c.params[0], ['manager']);
    requireFields(c.body, ['email', 'role']);
    if (!['owner', 'resident'].includes(c.body.role)) throw bad('role is owner or resident');
    if (c.body.role === 'resident') { requireFields(c.body, ['leaseId']); const l = leaseOf(c.db, String(c.body.leaseId)); if (l.property_id !== c.params[0]) throw bad('That lease is on another property'); }
    const email = String(c.body.email).toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw bad('email is not valid');
    const token = 'rinv_' + randomBytes(20).toString('hex');
    const id = newId('rinv');
    run(c.db, 'INSERT INTO rental_invites (id, token_hash, property_id, lease_id, email, role, created_at, expires_at) VALUES (?,?,?,?,?,?,?,?)',
      id, sha256(token), c.params[0], c.body.leaseId ?? null, email, c.body.role, now(), new Date(Date.now() + 14 * 864e5).toISOString());
    const delivery = await sendInviteEmail(c.db, { id, email, role: c.body.role, property_id: c.params[0] }, token);
    return { token, role: c.body.role, email, delivery,
      note: delivery.delivered ? 'Invitation email sent.' : 'The invite was created but the email has NOT left the platform — no mail transport is configured, so it is queued in the outbox. Send the person the token yourself for now; it is also what the register page asks for.' };
  });

  app.get('/rentals/properties/:id/invites', 'any', (c) => {
    need_(c.db, c.auth, c.params[0], ['manager', 'owner']);
    return { invites: all(c.db, 'SELECT * FROM rental_invites WHERE property_id = ? ORDER BY created_at DESC', c.params[0]).map((r) => inviteView(c.db, r)) };
  });

  // Resend: the original token is stored only as a hash, so a resend rotates
  // it (the old token stops working) and emails the new one.
  app.post('/rentals/invites/:id/resend', 'any', async (c) => {
    const inv = need(one(c.db, 'SELECT * FROM rental_invites WHERE id = ?', c.params[0]), 'Invite');
    need_(c.db, c.auth, inv.property_id, ['manager']);
    if (inv.accepted_at) throw new HttpError(409, 'This invite was already accepted');
    const token = 'rinv_' + randomBytes(20).toString('hex');
    run(c.db, 'UPDATE rental_invites SET token_hash = ?, expires_at = ? WHERE id = ?', sha256(token), new Date(Date.now() + 14 * 864e5).toISOString(), inv.id);
    const delivery = await sendInviteEmail(c.db, inv, token);
    return { token, email: inv.email, role: inv.role, delivery,
      note: delivery.delivered ? 'Invitation email sent again (new token — the old one no longer works).' : 'Resent, but the email has NOT left the platform — no mail transport is configured, so it is queued in the outbox. Send the person the new token yourself.' };
  });

  app.post('/rentals/invites/:token/accept', 'public', (c) => {
    const inv = need(one(c.db, 'SELECT * FROM rental_invites WHERE token_hash = ?', sha256(String(c.params[0]))), 'Invite');
    if (inv.accepted_at) throw new HttpError(409, 'This invite was already used');
    if (inv.expires_at < now()) throw new HttpError(410, 'This invite has expired');
    if (c.body.acceptTerms !== true) throw bad('Accept the platform terms to join: acceptTerms: true');
    return tx(c.db, () => {
      let a = one(c.db, 'SELECT id, tenant_id FROM accounts WHERE email = ?', inv.email);
      if (a) { if (!checkPassword(c.db, a.id, c.body.password ?? '')) throw new HttpError(401, 'This email already has an account: send its password'); }
      else {
        requireFields(c.body, ['password']);
        const tenantId = newId('ten');
        run(c.db, 'INSERT INTO tenants (id, name, kind, settings_json, created_at) VALUES (?,?,?,?,?)', tenantId, String(c.body.name ?? inv.email).slice(0, 120), 'household', '{}', now());
        const id = newId('acct');
        run(c.db, 'INSERT INTO accounts (id, tenant_id, email, name, role, api_key_hash, created_at) VALUES (?,?,?,?,?,?,?)', id, tenantId, inv.email, String(c.body.name ?? '').slice(0, 120), 'homeowner', sha256(newApiKey()), now());
        setPassword(c.db, id, c.body.password);
        a = { id, tenant_id: tenantId };
      }
      if (!one(c.db, "SELECT 1 FROM consents WHERE account_id = ? AND consent_key = 'platform_terms' AND revoked_at IS NULL", a.id)) grantConsent(c.db, a.id, a.tenant_id, 'platform_terms');
      run(c.db, 'INSERT OR REPLACE INTO rental_members (property_id, account_id, role, lease_id, since) VALUES (?,?,?,?,?)', inv.property_id, a.id, inv.role, inv.lease_id, now());
      run(c.db, 'UPDATE rental_invites SET accepted_at = ? WHERE id = ?', now(), inv.id);
      const s = createSession(c.db, a.id);
      return { propertyId: inv.property_id, role: inv.role, accountId: a.id, token: s.token };
    });
  });

  // ======================= leasing: listings, leads, applications =======================
  // Defect #34 (Adriana Ortega, Dec 18 2026): where a listing is published was
  // nowhere stated. It is stated on every listing now, in the product, so the
  // answer is not a guess: BuildToKey only, no outside syndication.
  const LISTING_PUBLICATION = 'Listed on BuildToKey only — listings are not syndicated to outside rental sites.';
  app.post('/rentals/units/:id/listings', 'any', (c) => {
    const u = need(one(c.db, 'SELECT * FROM rental_units WHERE id = ?', c.params[0]), 'Unit');
    need_(c.db, c.auth, u.property_id, ['manager']);
    requireFields(c.body, ['askingRentCents', 'availableOn', 'criteria']);
    if (!isDate(c.body.availableOn)) throw bad('availableOn must be YYYY-MM-DD');
    if (String(c.body.criteria).trim().length < 20) throw bad('Write the application criteria — the same for every applicant');
    if (one(c.db, "SELECT 1 FROM rental_listings WHERE unit_id = ? AND status = 'open'", u.id)) throw new HttpError(409, 'This unit already has an open listing');
    const d = { title: txt(c.body.title, 120) ?? u.label, askingRentCents: cents(c.body.askingRentCents, 'askingRentCents'), depositCents: c.body.depositCents == null ? null : cents(c.body.depositCents, 'depositCents'),
      availableOn: c.body.availableOn, criteria: txt(c.body.criteria, 3000), pets: txt(c.body.pets, 300), description: txt(c.body.description, 4000), setBy: c.auth.accountId };
    const id = newId('rl');
    run(c.db, 'INSERT INTO rental_listings (id, unit_id, property_id, json, status, created_at) VALUES (?,?,?,?,?,?)', id, u.id, u.property_id, JSON.stringify(d), 'open', now());
    return { id, unitId: u.id, status: 'open', publication: LISTING_PUBLICATION, ...d };
  });

  const listingOf = (db: any, id: string) => { const r = need(one(db, 'SELECT * FROM rental_listings WHERE id = ?', id), 'Listing'); return { ...r, d: JSON.parse(r.json) }; };
  const unitOf = (db: any, id: string) => { const u = need(one(db, 'SELECT * FROM rental_units WHERE id = ?', id), 'Unit'); return { ...u, ...JSON.parse(u.json) }; };

  app.get('/rentals/listings', 'any', (c) => {
    if (!canManage(c.db, c.auth)) throw forbidden();
    const mine = managerTenantIds(c.db, c.auth);
    return { listings: all(c.db, `SELECT l.* FROM rental_listings l JOIN rental_properties p ON p.id = l.property_id WHERE ${managedPred(mine)} ORDER BY l.created_at DESC`, ...managedArgs(mine))
      .map((l) => ({ id: l.id, unitId: l.unit_id, propertyId: l.property_id, status: l.status, publication: LISTING_PUBLICATION, ...JSON.parse(l.json),
        leads: Number(one(c.db, 'SELECT COUNT(*) AS n FROM rental_leads WHERE listing_id = ?', l.id).n), applications: Number(one(c.db, 'SELECT COUNT(*) AS n FROM rental_applications WHERE listing_id = ?', l.id).n) })) };
  });

  app.post('/rentals/listings/:id/leads', 'any', (c) => {
    const l = listingOf(c.db, c.params[0]);
    need_(c.db, c.auth, l.property_id, ['manager']);
    requireFields(c.body, ['name']);
    if (!c.body.email && !c.body.phone) throw bad('An email or a phone to reach them');
    const id = newId('rld');
    const d = { name: txt(c.body.name, 120), email: txt(c.body.email, 200), phone: txt(c.body.phone, 40), source: txt(c.body.source, 40) ?? 'manual', messages: c.body.message ? [{ from: 'prospect', text: txt(c.body.message, 2000), at: now() }] : [], tour: null };
    run(c.db, 'INSERT INTO rental_leads (id, listing_id, json, status, created_at) VALUES (?,?,?,?,?)', id, l.id, JSON.stringify(d), 'new', now());
    return { id, listingId: l.id, status: 'new', ...d };
  });

  // The lead's working life: a status a person moves, a tour that can actually be booked, a message
  // thread the manager writes on (and can send from, through the platform's mail), and conversion
  // into an application — which still needs the applicant's own screening consent.
  const leadOf = (c: any) => { const r = need(one(c.db, 'SELECT * FROM rental_leads WHERE id = ?', c.params[0]), 'Lead'); const l = listingOf(c.db, r.listing_id); need_(c.db, c.auth, l.property_id, ['manager']); return { r, d: JSON.parse(r.json), l }; };
  const leadView = (r: any) => ({ id: r.id, listingId: r.listing_id, status: r.status, createdAt: r.created_at, ...JSON.parse(r.json) });
  const saveLead = (c: any, r: any, d: any, status?: string) => run(c.db, 'UPDATE rental_leads SET json = ?, status = ? WHERE id = ?', JSON.stringify(d), status ?? r.status, r.id);

  app.post('/rentals/leads/:id/status', 'any', (c) => {
    const { r, d } = leadOf(c);
    requireFields(c.body, ['status']);
    if (!['contacted', 'touring', 'applied', 'leased', 'lost'].includes(c.body.status)) throw bad('status is contacted, touring, applied, leased or lost');
    if (c.body.status === 'lost') d.lostReason = txt(c.body.lostReason, 300);
    d.statusBy = c.auth.accountId; d.statusAt = now();
    saveLead(c, r, d, c.body.status);
    return leadView(one(c.db, 'SELECT * FROM rental_leads WHERE id = ?', r.id));
  });

  app.post('/rentals/leads/:id/tour', 'any', (c) => {
    const { r, d } = leadOf(c);
    if (c.body.cancel === true) { if (d.tour) d.tour = { ...d.tour, status: 'cancelled', cancelledAt: now(), by: c.auth.accountId }; }
    else {
      requireFields(c.body, ['on']);
      if (!isDate(String(c.body.on).slice(0, 10))) throw bad('on is the tour date (YYYY-MM-DD, with a time in the note if needed)');
      d.tour = { on: String(c.body.on).slice(0, 10), note: txt(c.body.note, 200), status: 'booked', bookedAt: now(), by: c.auth.accountId };
      if (r.status === 'new' || r.status === 'contacted') { saveLead(c, r, d, 'touring'); return leadView(one(c.db, 'SELECT * FROM rental_leads WHERE id = ?', r.id)); }
    }
    saveLead(c, r, d);
    return leadView(one(c.db, 'SELECT * FROM rental_leads WHERE id = ?', r.id));
  });

  // A person writes and sends; the thread keeps what was said and whether the mail actually left.
  app.post('/rentals/leads/:id/messages', 'any', async (c) => {
    const { r, d, l } = leadOf(c);
    requireFields(c.body, ['text']);
    const text = String(c.body.text).slice(0, 4000);
    const entry: any = { from: 'manager', text, at: now(), by: c.auth.accountId, delivery: null };
    if (c.body.deliver === 'email') {
      if (!d.email) throw bad('This lead has no email address to send to');
      entry.delivery = await sendEmail(c.db, d.email, `About ${l.d.title ?? 'your inquiry'}`, text);
    }
    d.messages = [...(d.messages ?? []), entry];
    if (r.status === 'new') { saveLead(c, r, d, 'contacted'); return { ...leadView(one(c.db, 'SELECT * FROM rental_leads WHERE id = ?', r.id)), delivery: entry.delivery }; }
    saveLead(c, r, d);
    return { ...leadView(one(c.db, 'SELECT * FROM rental_leads WHERE id = ?', r.id)), delivery: entry.delivery };
  });

  app.post('/rentals/leads/:id/convert', 'any', (c) => {
    const { r, d, l } = leadOf(c);
    if (l.status !== 'open') throw new HttpError(409, 'This listing is closed');
    if (c.body.screeningConsent !== true) throw bad('Converting to an application needs the applicant’s screening consent (screeningConsent: true), given by the applicant');
    const id = newId('rap');
    const ad = { applicant: { name: d.name, email: d.email ?? null, phone: d.phone ?? null }, moveInOn: isDate(c.body.moveInOn) ? c.body.moveInOn : null,
      occupants: Number.isInteger(c.body.occupants) ? c.body.occupants : null, criteriaShown: l.d.criteria, screening: null as any, decision: null as any, screeningConsentAt: now() };
    tx(c.db, () => {
      run(c.db, 'INSERT INTO rental_applications (id, listing_id, json, status, created_at, updated_at) VALUES (?,?,?,?,?,?)', id, l.id, JSON.stringify(ad), 'submitted', now(), now());
      d.applicationId = id; saveLead(c, r, d, 'applied');
    });
    return { applicationId: id, lead: leadView(one(c.db, 'SELECT * FROM rental_leads WHERE id = ?', r.id)) };
  });

  // The leasing agent drafts; a person sends.
  app.post('/rentals/listings/:id/reply-draft', 'any', (c) => {
    const l = listingOf(c.db, c.params[0]);
    need_(c.db, c.auth, l.property_id, ['manager']);
    requireFields(c.body, ['question']);
    return replyDraft(l.d, unitOf(c.db, l.unit_id), String(c.body.question).slice(0, 2000));
  });

  app.post('/rentals/listings/:id/applications', 'any', (c) => {
    const l = listingOf(c.db, c.params[0]);
    need_(c.db, c.auth, l.property_id, ['manager']);
    if (l.status !== 'open') throw new HttpError(409, 'This listing is closed');
    requireFields(c.body, ['name', 'email', 'screeningConsent']);
    if (c.body.screeningConsent !== true) throw bad('A screening report needs the applicant’s written consent');
    const id = newId('rap');
    const d = { applicant: { name: txt(c.body.name, 120), email: txt(c.body.email, 200), phone: txt(c.body.phone, 40) }, moveInOn: isDate(c.body.moveInOn) ? c.body.moveInOn : null,
      occupants: Number.isInteger(c.body.occupants) ? c.body.occupants : null, criteriaShown: l.d.criteria, screening: null as any, decision: null as any, screeningConsentAt: now(), documents: [] as any[], messages: [] as any[] };
    run(c.db, 'INSERT INTO rental_applications (id, listing_id, json, status, created_at, updated_at) VALUES (?,?,?,?,?,?)', id, l.id, JSON.stringify(d), 'submitted', now(), now());
    return { id, listingId: l.id, status: 'submitted', ...d };
  });

  // Defect #35 (Adriana Ortega, Dec 18 2026): applications could only be
  // typed in by the manager — an applicant had no way to apply. This is the
  // applicant's own door (the "Apply Now" target): no account, the listing's
  // written criteria are what they are shown and judged on, screening still
  // needs their own consent, and the application lands on the manager's desk
  // (GET /rentals/listings/:id/applications) with its status tracked through
  // submitted → under_review → screening → approved/denied. Supporting
  // documents are declared by kind at apply time; the manager attaches the
  // received files by SHA (POST /rentals/applications/:id/documents) so the
  // record holds what was actually reviewed. Rate-limited per IP like the
  // other public rentals door.
  const DOC_KINDS = ['application', 'bank_statement', 'proof_of_income', 'photo_id', 'social_security', 'esa_documentation', 'other'];
  const applyHits = new Map<string, number[]>();
  app.post('/rentals/listings/:id/apply', 'public', (c) => {
    const ip = String(c.headers['x-forwarded-for'] ?? 'local').split(',')[0], t = Date.now(), w = (applyHits.get(ip) ?? []).filter((x) => t - x < 60_000);
    if (w.length >= 5) throw new HttpError(429, 'Too many applications — try again in a minute'); w.push(t); applyHits.set(ip, w);
    const l = listingOf(c.db, c.params[0]);
    if (l.status !== 'open') throw new HttpError(409, 'This listing is closed');
    requireFields(c.body, ['name', 'email', 'screeningConsent']);
    if (c.body.screeningConsent !== true) throw bad('A screening report needs the applicant’s written consent (screeningConsent: true)');
    const email = String(c.body.email).toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw bad('email is not valid');
    const documents = (Array.isArray(c.body.documents) ? c.body.documents : []).slice(0, 12).map((x: any) => {
      if (!DOC_KINDS.includes(x?.kind)) throw bad(`document kind is one of: ${DOC_KINDS.join(', ')}`);
      return { kind: x.kind, name: txt(x.name, 200) ?? x.kind, sha256: null as string | null, declaredAt: now() };
    });
    const id = newId('rap');
    const d = { applicant: { name: txt(c.body.name, 120), email: txt(c.body.email, 200), phone: txt(c.body.phone, 40) }, moveInOn: isDate(c.body.moveInOn) ? c.body.moveInOn : null,
      occupants: Number.isInteger(c.body.occupants) ? c.body.occupants : null, criteriaShown: l.d.criteria, screening: null as any, decision: null as any, screeningConsentAt: now(), documents, messages: [] as any[], source: 'apply_now' };
    run(c.db, 'INSERT INTO rental_applications (id, listing_id, json, status, created_at, updated_at) VALUES (?,?,?,?,?,?)', id, l.id, JSON.stringify(d), 'submitted', now(), now());
    return { id, listingId: l.id, status: 'submitted', criteriaShown: l.d.criteria, note: 'Your application is with the property manager. Every applicant is judged on the same written criteria shown here.' };
  });

  const appOf = (c: any) => { const r = need(one(c.db, 'SELECT * FROM rental_applications WHERE id = ?', c.params[0]), 'Application'); const l = listingOf(c.db, r.listing_id); need_(c.db, c.auth, l.property_id, ['manager']); return { r, d: JSON.parse(r.json), l }; };

  // Screening runs with an outside screening company; the platform records the result, never the score itself.
  app.post('/rentals/applications/:id/screening', 'any', (c) => {
    requireFields(c.body, ['provider', 'reference', 'result']);
    const { r, d } = appOf(c);
    if (!['meets_criteria', 'does_not_meet', 'needs_review'].includes(c.body.result)) throw bad('result is meets_criteria, does_not_meet or needs_review');
    d.screening = { provider: txt(c.body.provider, 80), reference: txt(c.body.reference, 80), result: c.body.result, at: now(), by: c.auth.accountId };
    run(c.db, 'UPDATE rental_applications SET json = ?, status = ?, updated_at = ? WHERE id = ?', JSON.stringify(d), 'screening', now(), r.id);
    return { id: r.id, status: 'screening', ...d };
  });

  app.get('/rentals/listings/:id/applications', 'any', (c) => {
    const l = listingOf(c.db, c.params[0]);
    need_(c.db, c.auth, l.property_id, ['manager']);
    return { criteria: l.d.criteria, applications: all(c.db, 'SELECT * FROM rental_applications WHERE listing_id = ? ORDER BY created_at', l.id).map((r) => ({ id: r.id, status: r.status, ...JSON.parse(r.json) })) };
  });

  // Defect #35, the desk side of the flow: move an application under review,
  // attach the supporting documents actually received (uploaded through
  // /files, attached by SHA — the platform's evidence pattern), and write to
  // the applicant on the application's own thread (a person sends; delivery
  // is reported honestly, same as lead messages).
  app.post('/rentals/applications/:id/status', 'any', (c) => {
    const { r, d } = appOf(c);
    requireFields(c.body, ['status']);
    if (c.body.status !== 'under_review') throw bad('status here is under_review — screening and the decision have their own routes');
    if (r.status !== 'submitted') throw new HttpError(409, `This application is ${r.status}`);
    // The status column's CHECK (schema-v8) predates the review step, so
    // "under review" is recorded on the application's record, not the
    // column; the decision route accepts a reviewed application as-is.
    d.review = { status: 'under_review', at: now(), by: c.auth.accountId };
    run(c.db, 'UPDATE rental_applications SET json = ?, updated_at = ? WHERE id = ?', JSON.stringify(d), now(), r.id);
    return { id: r.id, status: r.status, ...d };
  });

  app.post('/rentals/applications/:id/documents', 'any', (c) => {
    const { r, d } = appOf(c);
    requireFields(c.body, ['sha256', 'kind']);
    if (!DOC_KINDS.includes(c.body.kind)) throw bad(`kind is one of: ${DOC_KINDS.join(', ')}`);
    const sha = String(c.body.sha256);
    assertTenantHasBlob(c.db, c.auth.tenantId, sha);
    d.documents = [...(d.documents ?? []), { kind: c.body.kind, name: txt(c.body.name, 200) ?? c.body.kind, sha256: sha, attachedAt: now(), by: c.auth.accountId }];
    run(c.db, 'UPDATE rental_applications SET json = ?, updated_at = ? WHERE id = ?', JSON.stringify(d), now(), r.id);
    return { id: r.id, status: r.status, ...d };
  });

  app.post('/rentals/applications/:id/messages', 'any', async (c) => {
    const { r, d } = appOf(c);
    requireFields(c.body, ['text']);
    const text = String(c.body.text).slice(0, 4000);
    const entry: any = { from: 'manager', text, at: now(), by: c.auth.accountId, delivery: null };
    if (c.body.deliver === 'email') {
      if (!d.applicant?.email) throw bad('This application has no email address to send to');
      entry.delivery = await sendEmail(c.db, d.applicant.email, 'About your rental application', text);
    }
    d.messages = [...(d.messages ?? []), entry];
    run(c.db, 'UPDATE rental_applications SET json = ?, updated_at = ? WHERE id = ?', JSON.stringify(d), now(), r.id);
    return { id: r.id, status: r.status, ...d, delivery: entry.delivery };
  });

  app.post('/rentals/applications/:id/decision', 'any', (c) => {
    requireFields(c.body, ['decision']);
    const { r, d } = appOf(c);
    if (!['submitted', 'under_review', 'screening'].includes(r.status)) throw new HttpError(409, `This application is ${r.status}`);
    if (!['approved', 'denied'].includes(c.body.decision)) throw bad('decision is approved or denied');
    if (c.body.decision === 'denied') {
      // Fair housing: a denial names which written criterion was not met; a screening report used means an adverse-action notice.
      if (!c.body.criterion || String(c.body.criterion).trim().length < 5) throw bad('Name the written criterion that was not met');
      if (d.screening && c.body.adverseActionNoticeSent !== true) throw new HttpError(409, 'A screening report was used: send the adverse-action notice, then record it (adverseActionNoticeSent: true)');
    }
    d.decision = { decision: c.body.decision, criterion: txt(c.body.criterion, 500), adverseActionNoticeSent: c.body.adverseActionNoticeSent === true, by: c.auth.accountId, at: now() };
    run(c.db, 'UPDATE rental_applications SET json = ?, status = ?, updated_at = ? WHERE id = ?', JSON.stringify(d), c.body.decision, now(), r.id);
    return { id: r.id, status: c.body.decision, ...d };
  });

  // ======================= leases and the ledger =======================
  app.post('/rentals/units/:id/leases', 'any', (c) => {
    const u = unitOf(c.db, c.params[0]);
    need_(c.db, c.auth, u.property_id, ['manager']);
    requireFields(c.body, ['residents', 'startOn', 'rentCents', 'dueDay']);
    if (one(c.db, "SELECT 1 FROM leases WHERE unit_id = ? AND status = 'active'", u.id)) throw new HttpError(409, 'This unit has an active lease');
    if (!isDate(c.body.startOn) || (c.body.endOn && !isDate(c.body.endOn))) throw bad('Dates are YYYY-MM-DD');
    if (c.body.endOn && c.body.endOn <= c.body.startOn) throw bad('The lease ends after it starts');
    if (!Number.isInteger(c.body.dueDay) || c.body.dueDay < 1 || c.body.dueDay > 28) throw bad('dueDay is 1–28');
    const residents = (Array.isArray(c.body.residents) ? c.body.residents : []).slice(0, 10).map((x: any) => ({ name: txt(x?.name, 120), email: txt(x?.email, 200) }));
    if (!residents.length || residents.some((x: any) => !x.name)) throw bad('Name every resident on the lease');
    const lateFee = c.body.lateFee ? { graceDays: Number.isInteger(c.body.lateFee.graceDays) && c.body.lateFee.graceDays >= 0 ? c.body.lateFee.graceDays : (() => { throw bad('lateFee.graceDays is a whole number'); })(), amountCents: cents(c.body.lateFee.amountCents, 'lateFee.amountCents') } : null;
    const depositCents = c.body.depositCents == null ? 0 : cents(c.body.depositCents, 'depositCents');
    const d = { unitLabel: u.label, residents, startOn: c.body.startOn, endOn: c.body.endOn ?? null, rentCents: cents(c.body.rentCents, 'rentCents'), dueDay: c.body.dueDay, lateFee,
      deposit: depositCents ? { amountCents: depositCents, receivedOn: isDate(c.body.depositReceivedOn) ? c.body.depositReceivedOn : null, holding: txt(c.body.depositHolding, 300), holdingNoticeOn: null } : null,
      applicationId: txt(c.body.applicationId, 40), setBy: c.auth.accountId };
    const id = newId('lse');
    tx(c.db, () => {
      run(c.db, 'INSERT INTO leases (id, unit_id, property_id, json, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?)', id, u.id, u.property_id, JSON.stringify(d), 'active', now(), now());
      run(c.db, "UPDATE rental_units SET status = 'occupied', status_since = ? WHERE id = ?", c.body.startOn, u.id);
      noteHome(c.db, u.property_id, 'rental_lease_started', { leaseId: id, unitLabel: u.label, startOn: c.body.startOn, endOn: c.body.endOn ?? null, rentCents: d.rentCents, residents: residents.map((x: any) => x.name) }, c.auth.accountId);
      run(c.db, "UPDATE rental_listings SET status = 'closed' WHERE unit_id = ? AND status = 'open'", u.id);
      if (d.deposit?.receivedOn) post(c.db, id, 'deposit_received', depositCents, c.auth.accountId, { memo: 'Security deposit received' });
    });
    return leaseView(c.db, one(c.db, 'SELECT * FROM leases WHERE id = ?', id));
  });

  const leaseAccess = (c: any, allowed: RentalRole[]) => {
    const l = leaseOf(c.db, c.params[0]);
    const role = need_(c.db, c.auth, l.property_id, allowed);
    if (role === 'resident' && !myLeaseIds(c.db, c.auth.accountId).includes(l.id)) throw new HttpError(404, 'Lease not found');
    return { l, role };
  };

  app.get('/rentals/leases/:id', 'any', (c) => {
    const { l } = leaseAccess(c, ['manager', 'owner', 'resident']);
    return { ...leaseView(c.db, l), ledger: all(c.db, 'SELECT id, kind, amount_cents AS amountCents, period, memo, ref, at FROM rent_ledger WHERE lease_id = ? ORDER BY id', l.id) };
  });

  app.get('/rentals/me', 'any', (c) => ({ leases: myLeaseIds(c.db, c.auth.accountId).map((id) => leaseView(c.db, one(c.db, 'SELECT * FROM leases WHERE id = ?', id))),
    managerTenants: managerTenantIds(c.db, c.auth).map((id) => ({ id, name: one(c.db, 'SELECT name FROM tenants WHERE id = ?', id)?.name ?? id })) }));

  // ======================= the resident's own profile (Defect #48) =======================
  // Defect #48 (Adriana Ortega, Dec 23 2026): residents could not create or
  // update a personal profile — the account existed (name, email) and that was
  // all. The profile lives on the person's ONE account: name and phone update
  // the account itself (the phone is also the recovery phone), and the rest —
  // emergency contact, vehicles, pets, how they prefer to be reached — sits on
  // the account's profile record (account_profiles).
  const profileOf = (db: any, accountId: string) => {
    const a = need(one(db, 'SELECT id, email, name, phone FROM accounts WHERE id = ?', accountId), 'Account');
    const row = one(db, 'SELECT json FROM account_profiles WHERE account_id = ?', accountId);
    const extra = row ? JSON.parse(row.json) : {};
    return { accountId: a.id, email: a.email, name: a.name, phone: a.phone ?? null,
      emergencyContact: extra.emergencyContact ?? null, vehicles: extra.vehicles ?? [], pets: extra.pets ?? [],
      preferredContact: extra.preferredContact ?? 'email', updatedAt: extra.updatedAt ?? null };
  };

  app.get('/rentals/profile', 'any', (c) => {
    if (c.auth.isAdmin) throw bad('The platform admin key has no resident profile');
    return profileOf(c.db, c.auth.accountId);
  });

  app.put('/rentals/profile', 'any', (c) => {
    if (c.auth.isAdmin) throw bad('The platform admin key has no resident profile');
    const cur = profileOf(c.db, c.auth.accountId);
    if (c.body.name !== undefined) {
      const name = String(c.body.name).trim().slice(0, 120);
      if (!name) throw bad('name cannot be empty');
      run(c.db, 'UPDATE accounts SET name = ? WHERE id = ?', name, c.auth.accountId);
    }
    if (c.body.phone !== undefined) {
      const phone = String(c.body.phone).replace(/[\s()\-]/g, '');
      if (!/^\+?\d{7,15}$/.test(phone)) throw bad('Enter a valid phone number');
      run(c.db, 'UPDATE accounts SET phone = ? WHERE id = ?', phone, c.auth.accountId);
    }
    const ec = c.body.emergencyContact === undefined ? cur.emergencyContact
      : c.body.emergencyContact === null ? null
      : { name: txt(c.body.emergencyContact?.name, 120), phone: txt(c.body.emergencyContact?.phone, 40), relation: txt(c.body.emergencyContact?.relation, 60) };
    if (ec && !ec.name && !ec.phone) throw bad('An emergency contact needs a name or a phone');
    const list = (v: unknown, fields: string[]) => (Array.isArray(v) ? v : []).slice(0, 6).map((x: any) => Object.fromEntries(fields.map((f) => [f, txt(x?.[f], 80)])));
    const vehicles = c.body.vehicles === undefined ? cur.vehicles : list(c.body.vehicles, ['make', 'model', 'plate', 'color']);
    const pets = c.body.pets === undefined ? cur.pets : list(c.body.pets, ['kind', 'name', 'breed', 'weight']);
    const preferredContact = c.body.preferredContact === undefined ? cur.preferredContact : c.body.preferredContact;
    if (!['email', 'phone', 'text'].includes(preferredContact)) throw bad('preferredContact is email, phone or text');
    const extra = { emergencyContact: ec, vehicles, pets, preferredContact, updatedAt: now() };
    run(c.db, 'INSERT INTO account_profiles (account_id, json, updated_at) VALUES (?,?,?) ON CONFLICT(account_id) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at',
      c.auth.accountId, JSON.stringify(extra), now());
    return profileOf(c.db, c.auth.accountId);
  });

  app.post('/rentals/leases/:id/payments', 'any', (c) => {
    const { l } = leaseAccess(c, ['manager']);
    requireFields(c.body, ['amountCents', 'method']);
    if (!['processor', 'check', 'money_order', 'cash', 'zelle', 'other'].includes(c.body.method)) throw bad('method is processor, check, money_order, cash, zelle or other');
    post(c.db, l.id, 'payment', cents(c.body.amountCents, 'amountCents') || (() => { throw bad('amountCents above zero'); })(), c.auth.accountId, { memo: `Payment (${c.body.method})`, ref: txt(c.body.reference, 80) });
    return leaseView(c.db, one(c.db, 'SELECT * FROM leases WHERE id = ?', l.id));
  });

  app.post('/rentals/leases/:id/credits', 'any', (c) => {
    const { l } = leaseAccess(c, ['manager']);
    requireFields(c.body, ['amountCents', 'reason']);
    post(c.db, l.id, 'credit', cents(c.body.amountCents, 'amountCents') || (() => { throw bad('amountCents above zero'); })(), c.auth.accountId, { memo: `Credit: ${String(c.body.reason).slice(0, 200)}` });
    return leaseView(c.db, one(c.db, 'SELECT * FROM leases WHERE id = ?', l.id));
  });

  // Defect #36 (Adriana Ortega, Dec 18 2026): the move-in balance could not be
  // edited or corrected — the only charges were the schedule's. A manager can
  // now post a manual charge (the move-in balance, a fee the lease allows) and
  // correct it with the payments/credits routes above; the ledger stays
  // append-only, so a correction is a new entry, never an edit of history.
  app.post('/rentals/leases/:id/charges', 'any', (c) => {
    const { l } = leaseAccess(c, ['manager']);
    requireFields(c.body, ['amountCents']);
    post(c.db, l.id, 'charge', cents(c.body.amountCents, 'amountCents') || (() => { throw bad('amountCents above zero'); })(), c.auth.accountId,
      { memo: txt(c.body.memo, 200) ?? 'Manual charge', period: isDate(c.body.period) ? String(c.body.period).slice(0, 7) : null });
    return leaseView(c.db, one(c.db, 'SELECT * FROM leases WHERE id = ?', l.id));
  });

  // Defect #36, the document half: an existing signed lease (e.g. from
  // DocuSign) can be put on the lease record — the file is uploaded through
  // /files first and attached by its SHA, the platform's evidence pattern —
  // so the lease can be opened and reviewed from the record. (Sending a
  // lease out for e-signature lives on the /esign endpoints just below.)
  app.post('/rentals/leases/:id/document', 'any', (c) => {
    const { l } = leaseAccess(c, ['manager']);
    requireFields(c.body, ['sha256']);
    const sha = String(c.body.sha256);
    assertTenantHasBlob(c.db, c.auth.tenantId, sha);
    l.d.document = { sha256: sha, name: txt(c.body.name, 200) ?? 'Lease document', at: now(), by: c.auth.accountId };
    run(c.db, 'UPDATE leases SET json = ?, updated_at = ? WHERE id = ?', JSON.stringify(l.d), now(), l.id);
    return leaseView(c.db, one(c.db, 'SELECT * FROM leases WHERE id = ?', l.id));
  });

  // Defect #46 (Adriana Ortega, Dec 23 2026): the lease document was attached
  // to the lease record but the resident could not open it — the file door
  // (/files/:sha/content) only serves a file to the company that uploaded it,
  // and the manager uploaded this one. This is the lease's own door: anyone
  // on the lease (manager, owner, the resident) opens the document from the
  // record; anyone else gets the same 404 as a lease they cannot see.
  app.get('/rentals/leases/:id/document/content', 'any', (c) => {
    const { l } = leaseAccess(c, ['manager', 'owner', 'resident']);
    if (!l.d.document?.sha256) throw new HttpError(404, 'No lease document on file');
    const obj = one(c.db, 'SELECT content_type FROM storage_objects WHERE sha256 = ?', l.d.document.sha256);
    if (!obj) throw new HttpError(404, 'No lease document on file');
    return new RawResponse(obj.content_type, readBlob(c.blobDir, l.d.document.sha256));
  });

  // ======================= resident rent payment (Defect #47) =======================
  // Defect #47 (Adriana Ortega, Dec 23 2026): residents had no payment section
  // at all. Payments stay PARKED the way Miguel set them (Dec 2026): no card
  // processor is integrated — the manager posts their own bank instructions
  // on the property (Zelle today; ACH / linked-account on the same record),
  // the resident pays through their own bank and REPORTS the
  // payment here, and the manager confirms it onto the ledger. A report alone
  // never moves the balance: BuildToKey never holds rent, and an unconfirmed
  // report is not a payment. The ledger entry lands only on the manager's
  // confirm, through the same post() as every other payment.
  // The rail is BANK-ONLY by Miguel's standing rule (Dec 24 2026): no credit
  // cards, ever — chargebacks hand the money back. Live processing is
  // deferred and links in later; the instructions record is shaped for the
  // bank rails it will plug into (Zelle, ACH, linked-account transfer) so
  // that day needs no data rework — and there are no card fields anywhere.
  const BANK_RAILS = ['zelle', 'ach', 'linked_account'];
  app.post('/rentals/properties/:id/payment-instructions', 'any', (c) => {
    need_(c.db, c.auth, c.params[0], ['manager']);
    const p = propertyOf(c.db, c.params[0]);
    const method = String(c.body.method ?? 'zelle');
    if (['card', 'credit_card', 'credit', 'debit_card'].includes(method)) throw bad('Cards are not accepted for rent — chargeback risk. Rent moves bank to bank: Zelle, ACH, or a linked-account transfer.');
    if (!BANK_RAILS.includes(method)) throw bad('method is zelle, ach or linked_account — bank rails only, no cards');
    const handle = txt(c.body.handle ?? c.body.zelleHandle, 120), name = txt(c.body.name ?? c.body.zelleName, 120);
    if (!handle && !name) throw bad('Give the receiving detail residents send rent to (for Zelle: the email or phone on the account)');
    p.d.paymentInstructions = { method, handle, name, zelleHandle: method === 'zelle' ? handle : '', zelleName: method === 'zelle' ? name : '', note: txt(c.body.note, 500), updatedAt: now(), updatedBy: c.auth.accountId };
    run(c.db, 'UPDATE rental_properties SET json = ? WHERE id = ?', JSON.stringify(p.d), p.id);
    return { propertyId: p.id, paymentInstructions: p.d.paymentInstructions };
  });

  const payView = (db: any, l: any) => {
    const p = propertyOf(db, l.property_id);
    return { leaseId: l.id, ...balanceOf(db, l.id), rentCents: l.d.rentCents, dueDay: l.d.dueDay,
      instructions: p.d.paymentInstructions ?? null,
      reports: (l.d.paymentReports ?? []).map((r: any) => ({ id: r.id, amountCents: r.amountCents, rail: r.rail ?? 'zelle', sentOn: r.sentOn, reference: r.reference, status: r.status, reportedAt: r.reportedAt, confirmedAt: r.confirmedAt ?? null, rejectReason: r.rejectReason ?? null })),
      note: 'Pay bank to bank using the instructions above (no cards — rent never rides a credit card), then report the payment here. Your manager confirms it onto the ledger — the balance moves on their confirmation, and BuildToKey never holds the money.' };
  };

  app.get('/rentals/leases/:id/pay', 'any', (c) => {
    const { l } = leaseAccess(c, ['manager', 'resident']);
    return payView(c.db, l);
  });

  app.post('/rentals/leases/:id/payments/report', 'any', (c) => {
    const { l } = leaseAccess(c, ['resident']);
    requireFields(c.body, ['amountCents']);
    const amt = cents(c.body.amountCents, 'amountCents') || (() => { throw bad('amountCents above zero'); })();
    if (c.body.sentOn && !isDate(c.body.sentOn)) throw bad('sentOn must be YYYY-MM-DD');
    const prop = propertyOf(c.db, l.property_id);
    const rail = BANK_RAILS.includes(String(c.body.rail)) ? String(c.body.rail) : (prop.d.paymentInstructions?.method ?? 'zelle');
    const report = { id: newId('rpr'), amountCents: amt, rail, sentOn: isDate(c.body.sentOn) ? c.body.sentOn : today(), reference: txt(c.body.reference, 80), status: 'reported', reportedAt: now(), reportedBy: c.auth.accountId, confirmedAt: null as string | null, confirmedBy: null as string | null, rejectReason: null as string | null };
    l.d.paymentReports = [...(l.d.paymentReports ?? []), report];
    run(c.db, 'UPDATE leases SET json = ?, updated_at = ? WHERE id = ?', JSON.stringify(l.d), now(), l.id);
    return { ...payView(c.db, leaseOf(c.db, l.id)), report, note: 'Reported. Your balance moves when your manager confirms the payment arrived.' };
  });

  app.post('/rentals/leases/:id/payments/reports/:rid/confirm', 'any', (c) => {
    const { l } = leaseAccess(c, ['manager']);
    const rep = (l.d.paymentReports ?? []).find((r: any) => r.id === c.params[1]);
    if (!rep) throw new HttpError(404, 'Payment report not found');
    if (rep.status !== 'reported') throw new HttpError(409, `This report is already ${rep.status}`);
    post(c.db, l.id, 'payment', rep.amountCents, c.auth.accountId, { memo: `Payment (${rep.rail ?? 'zelle'})`, ref: rep.reference });
    rep.status = 'confirmed'; rep.confirmedAt = now(); rep.confirmedBy = c.auth.accountId;
    run(c.db, 'UPDATE leases SET json = ?, updated_at = ? WHERE id = ?', JSON.stringify(l.d), now(), l.id);
    return { ...payView(c.db, leaseOf(c.db, l.id)), report: rep };
  });

  app.post('/rentals/leases/:id/payments/reports/:rid/reject', 'any', (c) => {
    const { l } = leaseAccess(c, ['manager']);
    const rep = (l.d.paymentReports ?? []).find((r: any) => r.id === c.params[1]);
    if (!rep) throw new HttpError(404, 'Payment report not found');
    if (rep.status !== 'reported') throw new HttpError(409, `This report is already ${rep.status}`);
    rep.status = 'rejected'; rep.rejectReason = txt(c.body.reason, 300); rep.confirmedAt = now(); rep.confirmedBy = c.auth.accountId;
    run(c.db, 'UPDATE leases SET json = ?, updated_at = ? WHERE id = ?', JSON.stringify(l.d), now(), l.id);
    return { ...payView(c.db, leaseOf(c.db, l.id)), report: rep };
  });

  // Defect #36, the sending half: the lease goes out for e-signature through
  // Dropbox Sign (core/esign). Signers are the lease's residents who have an
  // email on the record; the document is named by its hosted https URL
  // (Dropbox Sign pulls the file from there). Delivery is reported honestly,
  // exactly like the invite emails: with no Dropbox Sign account connected
  // the request is recorded as queued_no_provider and the manager is told
  // plainly it has NOT been sent. Sandbox/test mode only — connecting the
  // paid account and going live is Miguel's gate, and a test-mode completion
  // never reads as a signed lease.
  app.post('/rentals/leases/:id/esign', 'any', async (c) => {
    const { l } = leaseAccess(c, ['manager']);
    requireFields(c.body, ['fileUrl']);
    const fileUrl = String(c.body.fileUrl);
    if (!/^https:\/\//.test(fileUrl)) throw bad('fileUrl must be an https URL for the lease document');
    const signers = (l.d.residents ?? []).filter((x: any) => x?.email).map((x: any) => ({ name: String(x.name), email: String(x.email) }));
    if (!signers.length) throw bad('No resident on this lease has an email to sign with');
    const title = txt(c.body.title, 200) ?? `Lease — ${l.d.unitLabel ?? l.id}`;
    const res = await createSignatureRequest(c.db, { refKind: 'lease', refId: l.id, title, subject: txt(c.body.subject, 200) ?? undefined, message: txt(c.body.message, 1000) ?? undefined, signers, fileUrls: [fileUrl] });
    l.d.esign = { requestId: res.requestId, status: res.status, testMode: res.testMode, at: now(), by: c.auth.accountId };
    run(c.db, 'UPDATE leases SET json = ?, updated_at = ? WHERE id = ?', JSON.stringify(l.d), now(), l.id);
    const note = res.sent
      ? (res.testMode ? 'Sent to Dropbox Sign in TEST MODE — no signer was emailed and nothing is legally binding.' : 'Sent to Dropbox Sign for signature.')
      : 'This signature request has NOT been sent — no Dropbox Sign account is connected yet. It is recorded, and goes out when the account is connected.';
    return { ...leaseView(c.db, one(c.db, 'SELECT * FROM leases WHERE id = ?', l.id)), esign: { ...res }, note };
  });

  // The recorded state of the lease's latest signature request, refreshed
  // from Dropbox Sign first when there is a provider request to ask about.
  app.get('/rentals/leases/:id/esign', 'any', async (c) => {
    const { l } = leaseAccess(c, ['manager', 'owner', 'resident']);
    const latest = latestEsignForRef(c.db, 'lease', l.id);
    if (!latest) return { esign: null, refreshed: false };
    const { request, refreshed } = await refreshSignatureRequest(c.db, latest.id);
    if (refreshed && request && l.d.esign?.requestId === request.id && l.d.esign.status !== request.status) {
      l.d.esign = { ...l.d.esign, status: request.status };
      run(c.db, 'UPDATE leases SET json = ?, updated_at = ? WHERE id = ?', JSON.stringify(l.d), now(), l.id);
    }
    return { esign: request, refreshed };
  });

  app.post('/rentals/charges/run', 'any', (c) => {
    if (!canManage(c.db, c.auth)) throw forbidden();
    const asOf = isDate(c.body?.asOf) ? c.body.asOf : today();
    return { asOf, posted: runCharges(c.db, managerTenantIds(c.db, c.auth), asOf, c.auth.accountId) };
  });

  app.post('/rentals/leases/:id/deposit-holding-notice', 'any', (c) => {
    const { l } = leaseAccess(c, ['manager']);
    requireFields(c.body, ['sentOn']);
    if (!isDate(c.body.sentOn)) throw bad('sentOn must be YYYY-MM-DD');
    if (!l.d.deposit) throw new HttpError(409, 'This lease has no deposit');
    l.d.deposit.holdingNoticeOn = c.body.sentOn;
    run(c.db, 'UPDATE leases SET json = ?, updated_at = ? WHERE id = ?', JSON.stringify(l.d), now(), l.id);
    return leaseView(c.db, one(c.db, 'SELECT * FROM leases WHERE id = ?', l.id));
  });

  // Renewal: the owner's numbers, recorded. The agent never proposes a rent.
  app.post('/rentals/leases/:id/renewal', 'any', (c) => {
    const { l } = leaseAccess(c, ['manager']);
    requireFields(c.body, ['newEndOn', 'newRentCents']);
    if (!isDate(c.body.newEndOn) || (l.d.endOn && c.body.newEndOn <= l.d.endOn)) throw bad('newEndOn is a date after the current end');
    l.d.renewal = { offeredAt: now(), newEndOn: c.body.newEndOn, newRentCents: cents(c.body.newRentCents, 'newRentCents'), by: c.auth.accountId, status: 'offered' };
    run(c.db, 'UPDATE leases SET json = ?, updated_at = ? WHERE id = ?', JSON.stringify(l.d), now(), l.id);
    return leaseView(c.db, one(c.db, 'SELECT * FROM leases WHERE id = ?', l.id));
  });

  // The resident answers the offer. Acceptance extends the lease and stages the owner's rent to
  // apply from the renewal term's first month (runCharges reads nextRentCents); a decline is
  // recorded and the lease simply ends on its date — or the manager records a notice below.
  app.post('/rentals/leases/:id/renewal/respond', 'any', (c) => {
    const { l } = leaseAccess(c, ['manager', 'resident']);
    const rn = l.d.renewal;
    if (!rn || rn.status !== 'offered') throw new HttpError(409, 'No renewal is on offer for this lease');
    requireFields(c.body, ['accept']);
    if (c.body.accept === true) {
      rn.status = 'accepted'; rn.acceptedAt = now(); rn.acceptedBy = c.auth.accountId;
      l.d.nextRentCents = rn.newRentCents; l.d.rentChangesOn = addDays(String(l.d.endOn ?? today()), 1);
      l.d.endOn = rn.newEndOn;
    } else { rn.status = 'declined'; rn.declinedAt = now(); rn.declinedBy = c.auth.accountId; }
    run(c.db, 'UPDATE leases SET json = ?, updated_at = ? WHERE id = ?', JSON.stringify(l.d), now(), l.id);
    return leaseView(c.db, one(c.db, 'SELECT * FROM leases WHERE id = ?', l.id));
  });

  // The first rung of the delinquency ladder: a pay-or-vacate notice under the state's loaded rule.
  // No rule loaded for the state, no notice is generated here — the manager takes legal advice.
  app.post('/rentals/leases/:id/notices', 'any', (c) => {
    const { l } = leaseAccess(c, ['manager']);
    requireFields(c.body, ['kind']);
    if (c.body.kind !== 'pay_or_vacate') throw bad('kind is pay_or_vacate');
    const pd = propertyOf(c.db, l.property_id).d;
    const rule = NOTICE_RULES[String(pd.state ?? '').toUpperCase()];
    if (!rule) throw new HttpError(409, 'No notice rule loaded for this state — take legal advice; nothing was generated');
    const bal = balanceOf(c.db, l.id).balanceCents;
    if (bal <= 0) throw new HttpError(409, 'This lease has no balance to notice');
    const servedOn = isDate(c.body.servedOn) ? c.body.servedOn : today();
    const notice = { kind: 'pay_or_vacate', servedOn, amountCents: bal, payOrVacateBy: addBusinessDays(servedOn, rule.payOrVacateBusinessDays), method: txt(c.body.method, 40) ?? 'posted_or_delivered', citation: rule.citation, by: c.auth.accountId, at: now() };
    l.d.notices = [...(l.d.notices ?? []), notice];
    run(c.db, 'UPDATE leases SET json = ?, updated_at = ? WHERE id = ?', JSON.stringify(l.d), now(), l.id);
    return { ...leaseView(c.db, one(c.db, 'SELECT * FROM leases WHERE id = ?', l.id)), notice };
  });

  // A notice to vacate (either side gives it): the unit moves to "notice" so the rent roll and the
  // vacancy pipeline see it coming, and the date sits on the lease record.
  app.post('/rentals/leases/:id/notice', 'any', (c) => {
    const { l } = leaseAccess(c, ['manager', 'resident']);
    requireFields(c.body, ['moveOutOn']);
    if (l.status !== 'active') throw new HttpError(409, 'This lease already ended');
    if (!isDate(c.body.moveOutOn)) throw bad('moveOutOn must be YYYY-MM-DD');
    l.d.notice = { givenOn: today(), moveOutOn: c.body.moveOutOn, reason: txt(c.body.reason, 500), by: c.auth.accountId };
    tx(c.db, () => {
      run(c.db, 'UPDATE leases SET json = ?, updated_at = ? WHERE id = ?', JSON.stringify(l.d), now(), l.id);
      run(c.db, "UPDATE rental_units SET status = 'notice', status_since = ? WHERE id = ?", today(), l.unit_id);
    });
    return leaseView(c.db, one(c.db, 'SELECT * FROM leases WHERE id = ?', l.id));
  });

  // Condition inspections with photo evidence — the record a deposit claim stands on.
  app.post('/rentals/leases/:id/inspections', 'any', (c) => {
    const { l } = leaseAccess(c, ['manager']);
    requireFields(c.body, ['kind']);
    if (!['move_in', 'move_out'].includes(c.body.kind)) throw bad('kind is move_in or move_out');
    const items = (Array.isArray(c.body.items) ? c.body.items : []).slice(0, 60).map((x: any) => {
      if (!x?.label || !['good', 'fair', 'damaged'].includes(x.condition)) throw bad('Each item needs a label and a condition (good, fair or damaged)');
      return { label: txt(x.label, 80), condition: x.condition, note: txt(x.note, 500) };
    });
    const photos = (Array.isArray(c.body.photoShas) ? c.body.photoShas : []).slice(0, 24).map((s: any) => { const sha = String(s); assertTenantHasBlob(c.db, c.auth.tenantId, sha); return sha; });
    const inspection = { kind: c.body.kind, on: isDate(c.body.on) ? c.body.on : today(), items, photos, by: c.auth.accountId, at: now() };
    l.d.inspections = [...(l.d.inspections ?? []), inspection];
    run(c.db, 'UPDATE leases SET json = ?, updated_at = ? WHERE id = ?', JSON.stringify(l.d), now(), l.id);
    return { ...leaseView(c.db, one(c.db, 'SELECT * FROM leases WHERE id = ?', l.id)), inspection };
  });

  app.post('/rentals/leases/:id/move-out', 'any', (c) => {
    const { l } = leaseAccess(c, ['manager']);
    requireFields(c.body, ['movedOutOn']);
    if (l.status !== 'active') throw new HttpError(409, 'This lease already ended');
    if (!isDate(c.body.movedOutOn)) throw bad('movedOutOn must be YYYY-MM-DD');
    l.d.moveOut = { on: c.body.movedOutOn, forwardingAddress: txt(c.body.forwardingAddress, 300), by: c.auth.accountId };
    tx(c.db, () => {
      run(c.db, "UPDATE leases SET json = ?, status = 'ended', updated_at = ? WHERE id = ?", JSON.stringify(l.d), now(), l.id);
      run(c.db, "UPDATE rental_units SET status = 'vacant', status_since = ? WHERE id = ?", c.body.movedOutOn, l.unit_id);
      noteHome(c.db, l.property_id, 'rental_lease_ended', { leaseId: l.id, unitLabel: l.d.unitLabel, movedOutOn: c.body.movedOutOn }, c.auth.accountId);
    });
    const pd = propertyOf(c.db, l.property_id).d;
    const rule = DEPOSIT_RULES[pd.state];
    return { ...leaseView(c.db, one(c.db, 'SELECT * FROM leases WHERE id = ?', l.id)),
      depositDeadlines: rule ? { returnIfNoClaimBy: addDays(c.body.movedOutOn, rule.returnNoClaimDays), claimNoticeBy: addDays(c.body.movedOutOn, rule.claimNoticeDays), citation: rule.citation }
        : { note: 'No deposit rule loaded for this state — confirm the deadlines with local law.' } };
  });

  app.post('/rentals/leases/:id/deposit/return', 'any', (c) => {
    const { l } = leaseAccess(c, ['manager']);
    if (l.status !== 'ended') throw new HttpError(409, 'The deposit is settled after move-out');
    const held = balanceOf(c.db, l.id).depositHeldCents;
    const amt = cents(c.body.amountCents ?? held, 'amountCents');
    if (amt <= 0 || amt > held) throw bad(`Return up to the ${held} cents held`);
    post(c.db, l.id, 'deposit_returned', amt, c.auth.accountId, { memo: 'Deposit returned', ref: txt(c.body.reference, 80) });
    return leaseView(c.db, one(c.db, 'SELECT * FROM leases WHERE id = ?', l.id));
  });

  app.post('/rentals/leases/:id/deposit/claim', 'any', (c) => {
    const { l } = leaseAccess(c, ['manager']);
    requireFields(c.body, ['amountCents', 'reasons', 'noticeOn', 'noticeMethod']);
    if (l.status !== 'ended') throw new HttpError(409, 'A claim follows move-out');
    if (!isDate(c.body.noticeOn)) throw bad('noticeOn must be YYYY-MM-DD');
    const pd = propertyOf(c.db, l.property_id).d, rule = DEPOSIT_RULES[pd.state];
    if (rule && c.body.noticeOn > addDays(l.d.moveOut.on, rule.claimNoticeDays)) throw new HttpError(409, `The claim notice was due by ${addDays(l.d.moveOut.on, rule.claimNoticeDays)} (${rule.citation.split(':')[0]}) — a late claim cannot be recorded here; take legal advice`);
    if (rule && pd.state === 'FL' && c.body.noticeMethod !== 'certified_mail') throw bad('Florida requires the claim notice by certified mail (noticeMethod: certified_mail)');
    const held = balanceOf(c.db, l.id).depositHeldCents, amt = cents(c.body.amountCents, 'amountCents');
    if (amt <= 0 || amt > held) throw bad(`Claim up to the ${held} cents held`);
    l.d.depositClaim = { amountCents: amt, reasons: txt(c.body.reasons, 2000), noticeOn: c.body.noticeOn, noticeMethod: c.body.noticeMethod, by: c.auth.accountId, objectionBy: rule ? addDays(c.body.noticeOn, rule.objectionDays) : null };
    run(c.db, 'UPDATE leases SET json = ?, updated_at = ? WHERE id = ?', JSON.stringify(l.d), now(), l.id);
    return leaseView(c.db, one(c.db, 'SELECT * FROM leases WHERE id = ?', l.id));
  });

  app.post('/rentals/leases/:id/deposit/settle', 'any', (c) => {
    const { l } = leaseAccess(c, ['manager']);
    const claim = l.d.depositClaim;
    if (!claim) throw new HttpError(409, 'No claim to settle — return the deposit instead');
    if (claim.objectionBy && today() <= claim.objectionBy && c.body.tenantAgreed !== true) throw new HttpError(409, `The resident may object until ${claim.objectionBy}`);
    const held = balanceOf(c.db, l.id).depositHeldCents;
    const kept = Math.min(claim.amountCents, held);
    tx(c.db, () => {
      if (kept) post(c.db, l.id, 'deposit_claim', kept, c.auth.accountId, { memo: `Deposit claim: ${claim.reasons}` });
      if (held - kept > 0) post(c.db, l.id, 'deposit_returned', held - kept, c.auth.accountId, { memo: 'Deposit balance returned after the claim' });
    });
    return leaseView(c.db, one(c.db, 'SELECT * FROM leases WHERE id = ?', l.id));
  });

  app.get('/rentals/deadlines', 'any', (c) => {
    if (!canManage(c.db, c.auth)) throw forbidden();
    return { asOf: c.url.searchParams.get('asOf') ?? today(), deadlines: deadlines(c.db, managerTenantIds(c.db, c.auth), c.url.searchParams.get('asOf') ?? today()) };
  });

  // ======================= maintenance =======================
  // Defect #52 (Adriana Ortega, Dec 23 2026): the PM-side management status
  // (Pending / Scheduled / In Progress / Completed-Closed) rides on the
  // request's record as tracking.status — the status column's CHECK predates
  // it and keeps the work flow (new → assigned → completed → confirmed, or
  // sent_to_warranty / cancelled), the same split module 63 used for the
  // application review step in Defect #35. Until a manager first tracks a
  // request, its tracking status is read off the work flow.
  const trackingStatusOf = (r: any, d: any): string => d.tracking?.status
    ?? (r.status === 'new' ? 'pending' : r.status === 'assigned' ? 'in_progress' : r.status === 'sent_to_warranty' ? 'in_progress' : 'completed_closed');
  const reqView = (r: any, role?: string) => {
    const d = JSON.parse(r.json);
    const v: any = { id: r.id, unitId: r.unit_id, propertyId: r.property_id, status: r.status, createdAt: r.created_at, updatedAt: r.updated_at, ...d, trackingStatus: trackingStatusOf(r, d) };
    // Internal notes are the manager's own — never on a resident's or a vendor's view of the request.
    if ((role === 'resident' || role === 'vendor') && v.tracking) { const { internalNotes, ...pub } = v.tracking; v.tracking = pub; }
    return v;
  };
  const saveReq = (db: any, r: any, d: any, status?: string) => run(db, 'UPDATE rental_requests SET json = ?, status = ?, updated_at = ? WHERE id = ?', JSON.stringify(d), status ?? r.status, now(), r.id);
  const trackingOf = (d: any) => (d.tracking ??= { status: null, schedule: null, history: [], internalNotes: [], messages: [] });
  const reqOf = (c: any, allowed: RentalRole[]) => {
    const r = need(one(c.db, 'SELECT * FROM rental_requests WHERE id = ?', c.params[0]), 'Request');
    const role = need_(c.db, c.auth, r.property_id, allowed);
    const d = JSON.parse(r.json);
    if (role === 'resident' && d.openedBy !== c.auth.accountId && !myLeaseIds(c.db, c.auth.accountId).includes(d.leaseId)) throw new HttpError(404, 'Request not found');
    if (role === 'vendor' && d.vendorTenantId !== c.auth.tenantId) throw new HttpError(404, 'Request not found');
    return { r, d, role };
  };

  app.post('/rentals/units/:id/requests', 'any', (c) => {
    const u = unitOf(c.db, c.params[0]);
    const role = need_(c.db, c.auth, u.property_id, ['manager', 'resident']);
    requireFields(c.body, ['category', 'description']);
    const lease = one(c.db, "SELECT id FROM leases WHERE unit_id = ? AND status = 'active'", u.id);
    if (role === 'resident' && (!lease || !myLeaseIds(c.db, c.auth.accountId).includes(lease.id))) throw new HttpError(404, 'Unit not found');
    const category = String(c.body.category).slice(0, 40);
    const photos = (Array.isArray(c.body.photoShas) ? c.body.photoShas : []).slice(0, 12).map((s: any) => { const sha = String(s); assertTenantHasBlob(c.db, c.auth.tenantId, sha); return sha; });
    const p = propertyOf(c.db, u.property_id);
    // A house built on BuildToKey: ask the builder warranty first (module 44's coverage answer).
    const warranty = p.d.homeId ? coverageFor(c.db, p.d.homeId, category, today()) : null;
    const d = { category, description: txt(c.body.description, 4000), photos, entryAllowed: c.body.entryAllowed === true, openedBy: c.auth.accountId, leaseId: lease?.id ?? null,
      // Defect #51 (Adriana Ortega, Dec 23 2026): when the resident can be home
      // for the visit is part of the submission, not a phone call afterward.
      availability: txt(c.body.availability, 500), availabilityUpdatedAt: c.body.availability ? now() : null,
      triage: triage(String(c.body.description)), troubleshooting: TROUBLESHOOT[category] ?? TROUBLESHOOT.general, service: serviceForCategory(category),
      warranty: warranty ? { covered: warranty.covered, component: warranty.component, expiresOn: warranty.expiresOn, note: warranty.covered ? 'The builder’s warranty covers this — send it to the warranty desk instead of paying for it.' : warranty.reason } : null };
    const id = newId('rrq');
    run(c.db, 'INSERT INTO rental_requests (id, unit_id, property_id, json, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?)', id, u.id, u.property_id, JSON.stringify(d), 'new', now(), now());
    return reqView(one(c.db, 'SELECT * FROM rental_requests WHERE id = ?', id), role);
  });

  app.get('/rentals/requests', 'any', (c) => {
    if (canManage(c.db, c.auth)) { const mine = managerTenantIds(c.db, c.auth); return { requests: syncSentRequests(c.db, all(c.db, `SELECT r.* FROM rental_requests r JOIN rental_properties p ON p.id = r.property_id WHERE ${managedPred(mine)} ORDER BY r.created_at DESC`, ...managedArgs(mine)), c.auth.accountId).map((r) => reqView(r)) }; }
    if (c.auth.tenantKind === 'vendor') return { requests: all(c.db, "SELECT * FROM rental_requests WHERE json_extract(json,'$.vendorTenantId') = ? ORDER BY created_at DESC", c.auth.tenantId).map((r) => reqView(r, 'vendor')) };
    const leases = myLeaseIds(c.db, c.auth.accountId);
    return { requests: syncSentRequests(c.db, all(c.db, 'SELECT * FROM rental_requests ORDER BY created_at DESC'), c.auth.accountId).map((r) => reqView(r, 'resident')).filter((r) => r.openedBy === c.auth.accountId || leases.includes(r.leaseId)) };
  });

  app.post('/rentals/requests/:id/to-warranty', 'any', (c) => {
    const { r, d } = reqOf(c, ['manager']);
    if (r.status !== 'new') throw new HttpError(409, `This request is ${r.status}`);
    const p = propertyOf(c.db, r.property_id);
    if (!p.d.homeId) throw new HttpError(409, 'This property has no Home Record to claim against');
    const home = one(c.db, 'SELECT * FROM home_records WHERE id = ?', p.d.homeId);
    const tid = newId('wt');
    const td = { category: d.category, description: `${d.description} (rental unit ${unitOf(c.db, r.unit_id).label}; from rentals request ${r.id})`, photoSha256: d.photos[0] ?? null, photos: d.photos.map((s: string) => ({ sha256: s, name: null })),
      openedBy: c.auth.accountId, routedTo: 'builder', manufacturerTenantId: null, resolution: null, createdAt: now(), productId: null, symptom: null, urgency: d.triage.urgency === 'emergency' ? 'urgent' : 'routine', troubleshooting: { steps: d.troubleshooting, attempts: [] } };
    run(c.db, 'INSERT INTO warranty_tickets (id, tenant_id, home_id, json, status, updated_at) VALUES (?,?,?,?,?,?)', tid, home.tenant_id, home.id, JSON.stringify(td), 'open', now());
    enrichClaimAtIntake(c.db, home, one(c.db, 'SELECT * FROM warranty_tickets WHERE id = ?', tid), c.auth.accountId);
    d.warrantyTicketId = tid;
    run(c.db, 'UPDATE rental_requests SET json = ?, status = ?, updated_at = ? WHERE id = ?', JSON.stringify(d), 'sent_to_warranty', now(), r.id);
    noteHome(c.db, r.property_id, 'rental_warranty_sent', { requestId: r.id, ticketId: tid, category: d.category }, c.auth.accountId);
    return { ...reqView(one(c.db, 'SELECT * FROM rental_requests WHERE id = ?', r.id)), warrantyTicketId: tid };
  });

  // The round trip closes: read the warranty desk's answer back onto the request, so the resident
  // is not left watching "sent to warranty" after the desk has finished with it. One sync
  // function, three callers (G-7 finish): the manager's explicit sync, the resident's own
  // sync, and every request-list read — a closed ticket completes the request on sight.
  const syncWarranty = (db: any, r: any, d: any, actor: string) => {
    if (r.status !== 'sent_to_warranty' || !d.warrantyTicketId) return r;
    const t = one(db, 'SELECT * FROM warranty_tickets WHERE id = ?', d.warrantyTicketId);
    if (!t) return r;
    const td = JSON.parse(t.json);
    d.warrantySync = { ticketStatus: t.status, resolution: td.resolution ?? null, at: now(), by: actor };
    if (t.status === 'closed') {
      d.completed = { at: now(), by: actor, note: 'Handled by the builder’s warranty desk', photoSha256: null, payment: null, costCents: null };
      run(db, 'UPDATE rental_requests SET json = ?, status = ?, updated_at = ? WHERE id = ?', JSON.stringify(d), 'completed', now(), r.id);
      noteHome(db, r.property_id, 'rental_warranty_closed', { requestId: r.id, ticketId: t.id, category: d.category, resolution: td.resolution ?? null }, actor);
    } else run(db, 'UPDATE rental_requests SET json = ?, updated_at = ? WHERE id = ?', JSON.stringify(d), now(), r.id);
    return one(db, 'SELECT * FROM rental_requests WHERE id = ?', r.id);
  };
  const syncSentRequests = (db: any, rows: any[], actor: string) => rows.map((r) => r.status === 'sent_to_warranty' ? syncWarranty(db, r, JSON.parse(r.json), actor) : r);

  app.post('/rentals/requests/:id/warranty-sync', 'any', (c) => {
    const { r, d, role } = reqOf(c, ['manager', 'resident']);
    if (r.status !== 'sent_to_warranty' || !d.warrantyTicketId) throw new HttpError(409, 'This request is not at the warranty desk');
    need(one(c.db, 'SELECT * FROM warranty_tickets WHERE id = ?', d.warrantyTicketId), 'Warranty ticket');
    return reqView(syncWarranty(c.db, r, d, c.auth.accountId), role);
  });

  app.get('/rentals/requests/:id/trades', 'any', (c) => {
    const { d } = reqOf(c, ['manager']);
    const trades = all(c.db, 'SELECT v.tenant_id, v.json, t.name FROM vendor_profiles v JOIN tenants t ON t.id = v.tenant_id').map((r) => ({ tenantId: r.tenant_id, name: r.name, ...JSON.parse(r.json) }))
      .filter((v: any) => (v.services ?? []).includes(d.service)).map((v: any) => ({ tenantId: v.tenantId, name: v.name }));
    return { service: d.service, trades };
  });

  app.post('/rentals/requests/:id/assign', 'any', (c) => {
    requireFields(c.body, ['vendorTenantId']);
    const { r, d } = reqOf(c, ['manager']);
    if (!['new', 'assigned'].includes(r.status)) throw new HttpError(409, `This request is ${r.status}`);
    if (d.warranty?.covered && c.body.overrideWarranty !== true) throw new HttpError(409, 'The builder’s warranty covers this — send it to the warranty desk, or set overrideWarranty with a reason');
    const prof = one(c.db, 'SELECT json FROM vendor_profiles WHERE tenant_id = ?', String(c.body.vendorTenantId));
    if (!prof || !(JSON.parse(prof.json).services ?? []).includes(d.service)) throw bad(`That company does not offer ${d.service}`);
    if (d.warranty?.covered) { if (!c.body.reason) throw bad('Give the reason for paying instead of using the warranty'); d.warrantyOverride = { reason: txt(c.body.reason, 500), by: c.auth.accountId, at: now() }; }
    d.vendorTenantId = String(c.body.vendorTenantId); d.assigned = { at: now(), by: c.auth.accountId, window: txt(c.body.window, 80) };
    run(c.db, 'UPDATE rental_requests SET json = ?, status = ?, updated_at = ? WHERE id = ?', JSON.stringify(d), 'assigned', now(), r.id);
    return reqView(one(c.db, 'SELECT * FROM rental_requests WHERE id = ?', r.id));
  });

  app.post('/rentals/requests/:id/complete', 'any', async (c) => {
    const { r, d, role } = reqOf(c, ['vendor', 'manager']);
    if (r.status !== 'assigned') throw new HttpError(409, `This request is ${r.status}`);
    const photo = c.body.photoSha256 ? String(c.body.photoSha256) : null;
    if (photo) assertTenantHasBlob(c.db, c.auth.tenantId, photo);
    let payment: any = null;
    if (c.body.amountCents != null) {
      const p = propertyOf(c.db, r.property_id);
      payment = await chargeWithSplit(c.db, { vendorTenantId: d.vendorTenantId, amountCents: cents(c.body.amountCents, 'amountCents'), refKind: 'rental_repair', refId: r.id, description: `Rental repair — ${d.category}`, payerTenantId: p.tenant_id });
    }
    d.completed = { at: now(), by: c.auth.accountId, note: txt(c.body.note, 1000), photoSha256: photo, payment, costCents: payment?.amountCents ?? null };
    run(c.db, 'UPDATE rental_requests SET json = ?, status = ?, updated_at = ? WHERE id = ?', JSON.stringify(d), 'completed', now(), r.id);
    noteHome(c.db, r.property_id, 'rental_repair_completed', { requestId: r.id, category: d.category, costCents: d.completed.costCents, note: d.completed.note }, c.auth.accountId);
    return reqView(one(c.db, 'SELECT * FROM rental_requests WHERE id = ?', r.id), role);
  });

  app.post('/rentals/requests/:id/confirm', 'any', (c) => {
    const { r, d, role } = reqOf(c, ['resident', 'manager']);
    if (r.status !== 'completed') throw new HttpError(409, 'Confirm after the work is completed');
    d.confirmed = { at: now(), by: c.auth.accountId, note: txt(c.body?.note, 500) };
    run(c.db, 'UPDATE rental_requests SET json = ?, status = ?, updated_at = ? WHERE id = ?', JSON.stringify(d), 'confirmed', now(), r.id);
    return reqView(one(c.db, 'SELECT * FROM rental_requests WHERE id = ?', r.id), role);
  });

  // ======================= Defects #51 + #52: submission depth + PM tracking =======================
  // Defect #51: a submission is not one shot — the resident can add photos
  // after sending and set or change when they can be home; the manager sees
  // both on the request. Defect #52: the manager works the request from
  // submission through completion — tracking status with a history, internal
  // notes (never shown to the resident), and a message thread through the
  // portal (a person sends; email delivery is reported honestly, like the
  // lead and application threads).
  app.post('/rentals/requests/:id/photos', 'any', (c) => {
    const { r, d, role } = reqOf(c, ['resident', 'manager']);
    const add = (Array.isArray(c.body.photoShas) ? c.body.photoShas : []).slice(0, 12).map((s: any) => { const sha = String(s); assertTenantHasBlob(c.db, c.auth.tenantId, sha); return sha; });
    if (!add.length) throw bad('photoShas: the photos to add (upload them through /files first)');
    d.photos = [...(d.photos ?? []), ...add].slice(0, 24);
    saveReq(c.db, r, d);
    return reqView(one(c.db, 'SELECT * FROM rental_requests WHERE id = ?', r.id), role);
  });

  app.post('/rentals/requests/:id/availability', 'any', (c) => {
    const { r, d, role } = reqOf(c, ['resident', 'manager']);
    requireFields(c.body, ['availability']);
    d.availability = txt(c.body.availability, 500); d.availabilityUpdatedAt = now();
    saveReq(c.db, r, d);
    return reqView(one(c.db, 'SELECT * FROM rental_requests WHERE id = ?', r.id), role);
  });

  app.post('/rentals/requests/:id/track', 'any', (c) => {
    const { r, d } = reqOf(c, ['manager']);
    requireFields(c.body, ['status']);
    const status = String(c.body.status);
    if (!['pending', 'scheduled', 'in_progress', 'completed_closed'].includes(status)) throw bad('status is pending, scheduled, in_progress or completed_closed');
    if (r.status === 'sent_to_warranty') throw new HttpError(409, 'This request is at the warranty desk — its status follows the warranty ticket');
    if (status === 'completed_closed' && !['completed', 'confirmed', 'cancelled'].includes(r.status))
      throw new HttpError(409, 'Complete the work first (assign a trade and mark it complete), or close the request without work — a request is Completed/Closed only when the work is done or it is closed');
    if (status !== 'completed_closed' && ['completed', 'confirmed', 'cancelled'].includes(r.status))
      throw new HttpError(409, `This request is ${r.status} — it is already Completed/Closed`);
    const tr = trackingOf(d);
    if (status === 'scheduled') {
      if (!isDate(c.body.scheduledOn)) throw bad('scheduledOn (YYYY-MM-DD) is the visit date');
      tr.schedule = { on: c.body.scheduledOn, window: txt(c.body.window, 80), setAt: now(), setBy: c.auth.accountId };
    }
    if (status === 'pending' || status === 'in_progress') tr.schedule = tr.schedule ?? null;
    tr.status = status;
    tr.history = [...(tr.history ?? []), { status, at: now(), by: c.auth.accountId, note: txt(c.body.note, 300) }];
    saveReq(c.db, r, d);
    return reqView(one(c.db, 'SELECT * FROM rental_requests WHERE id = ?', r.id));
  });

  app.post('/rentals/requests/:id/close', 'any', (c) => {
    const { r, d } = reqOf(c, ['manager']);
    if (!['new', 'assigned'].includes(r.status)) throw new HttpError(409, `This request is ${r.status}`);
    const tr = trackingOf(d);
    tr.status = 'completed_closed';
    tr.history = [...(tr.history ?? []), { status: 'completed_closed', at: now(), by: c.auth.accountId, note: txt(c.body.reason, 300) ?? 'Closed without work' }];
    saveReq(c.db, r, d, 'cancelled');
    return reqView(one(c.db, 'SELECT * FROM rental_requests WHERE id = ?', r.id));
  });

  app.post('/rentals/requests/:id/notes', 'any', (c) => {
    const { r, d } = reqOf(c, ['manager']);
    requireFields(c.body, ['text']);
    const tr = trackingOf(d);
    tr.internalNotes = [...(tr.internalNotes ?? []), { text: String(c.body.text).slice(0, 2000), at: now(), by: c.auth.accountId }];
    saveReq(c.db, r, d);
    return reqView(one(c.db, 'SELECT * FROM rental_requests WHERE id = ?', r.id));
  });

  app.post('/rentals/requests/:id/messages', 'any', async (c) => {
    const { r, d, role } = reqOf(c, ['manager', 'resident']);
    requireFields(c.body, ['text']);
    const text = String(c.body.text).slice(0, 4000);
    const entry: any = { from: role, text, at: now(), by: c.auth.accountId, delivery: null };
    if (role === 'manager' && c.body.deliver === 'email') {
      const resident = d.openedBy ? one(c.db, 'SELECT email FROM accounts WHERE id = ?', d.openedBy) : null;
      if (!resident?.email) throw bad('This request has no resident account email to send to');
      entry.delivery = await sendEmail(c.db, resident.email, 'About your maintenance request', text);
    }
    const tr = trackingOf(d);
    tr.messages = [...(tr.messages ?? []), entry];
    saveReq(c.db, r, d);
    return { ...reqView(one(c.db, 'SELECT * FROM rental_requests WHERE id = ?', r.id), role), delivery: entry.delivery,
      note: role === 'resident' ? 'Sent to your property manager in the portal.' : (entry.delivery ? undefined : 'Recorded on the request thread in the portal — the resident sees it when they sign in.') };
  });

  // ======================= rent roll, owner statement, the agent =======================
  const rentRoll = (db: any, propertyId: string) => {
    const units = all(db, 'SELECT * FROM rental_units WHERE property_id = ? ORDER BY label', propertyId);
    const rows = units.map((u) => {
      const l = one(db, "SELECT * FROM leases WHERE unit_id = ? AND status = 'active'", u.id);
      const ld = l ? JSON.parse(l.json) : null;
      return { unit: u.label, status: u.status, statusSince: u.status_since, ...JSON.parse(u.json), leaseId: l?.id ?? null, residents: ld ? ld.residents.map((r: any) => r.name) : [], rentCents: ld?.rentCents ?? null, leaseEndOn: ld?.endOn ?? null, ...(l ? balanceOf(db, l.id) : { balanceCents: 0, depositHeldCents: 0 }) };
    });
    const inPlace = rows.reduce((n, r) => n + (r.rentCents ?? 0), 0);
    return { propertyId, asOf: today(), units: rows, unitCount: rows.length, occupied: rows.filter((r) => r.leaseId).length, monthlyInPlaceRentCents: inPlace, annualInPlaceRentCents: inPlace * 12,
      note: 'In-place rents from active leases, as recorded. A DSCR lender divides the rent by the loan’s monthly payment (principal, interest, taxes, insurance, association dues) — the lender sets that test.' };
  };
  app.get('/rentals/properties/:id/rent-roll', 'any', (c) => { need_(c.db, c.auth, c.params[0], ['manager', 'owner']); return rentRoll(c.db, c.params[0]); });

  app.get('/rentals/properties/:id/statement', 'any', (c) => {
    need_(c.db, c.auth, c.params[0], ['manager', 'owner']);
    const month = String(c.url.searchParams.get('month') ?? today().slice(0, 7));
    if (!/^\d{4}-\d{2}$/.test(month)) throw bad('month is YYYY-MM');
    const leases = all(c.db, 'SELECT id FROM leases WHERE property_id = ?', c.params[0]).map((r) => r.id);
    const sum = (kinds: string[]) => leases.length ? Number(one(c.db, `SELECT COALESCE(SUM(amount_cents),0) AS n FROM rent_ledger WHERE lease_id IN (${leases.map(() => '?').join(',')}) AND kind IN (${kinds.map(() => '?').join(',')}) AND substr(at,1,7) = ?`, ...leases, ...kinds, month).n) : 0;
    const repairs = all(c.db, "SELECT json FROM rental_requests WHERE property_id = ? AND json_extract(json,'$.completed.costCents') IS NOT NULL AND substr(json_extract(json,'$.completed.at'),1,7) = ?", c.params[0], month)
      .map((r) => { const d = JSON.parse(r.json); return { category: d.category, costCents: d.completed.costCents }; });
    const repairCents = repairs.reduce((n, r) => n + r.costCents, 0);
    const charged = sum(['charge', 'late_fee']), collected = sum(['payment']);
    return { propertyId: c.params[0], month, chargedCents: charged, collectedCents: collected, creditsCents: sum(['credit']), repairs, repairCents, netCents: collected - repairCents,
      note: 'Rent and repairs as recorded on BuildToKey. Money moves between the resident, the owner and the trades through their own accounts — BuildToKey never holds it.' };
  });

  // The whole portfolio in one statement — the read the Personal CFO hub mirrors for an owner whose
  // money also lives there. Same honesty rule: recorded figures only, money never held here.
  app.get('/rentals/portfolio/statement', 'any', (c) => {
    if (!canManage(c.db, c.auth)) throw forbidden();
    const month = String(c.url.searchParams.get('month') ?? today().slice(0, 7));
    if (!/^\d{4}-\d{2}$/.test(month)) throw bad('month is YYYY-MM');
    const properties: any[] = [];
    const mine = managerTenantIds(c.db, c.auth);
    for (const p of all(c.db, `SELECT p.* FROM rental_properties p WHERE ${managedPred(mine)} ORDER BY p.created_at`, ...managedArgs(mine))) {
      const leases = all(c.db, 'SELECT id FROM leases WHERE property_id = ?', p.id).map((r) => r.id);
      const sum = (kinds: string[]) => leases.length ? Number(one(c.db, `SELECT COALESCE(SUM(amount_cents),0) AS n FROM rent_ledger WHERE lease_id IN (${leases.map(() => '?').join(',')}) AND kind IN (${kinds.map(() => '?').join(',')}) AND substr(at,1,7) = ?`, ...leases, ...kinds, month).n) : 0;
      const repairCents = all(c.db, "SELECT json FROM rental_requests WHERE property_id = ? AND json_extract(json,'$.completed.costCents') IS NOT NULL AND substr(json_extract(json,'$.completed.at'),1,7) = ?", p.id, month)
        .reduce((n, r) => n + (JSON.parse(r.json).completed?.costCents ?? 0), 0);
      const charged = sum(['charge', 'late_fee']), collected = sum(['payment']);
      properties.push({ propertyId: p.id, name: JSON.parse(p.json).name, chargedCents: charged, collectedCents: collected, creditsCents: sum(['credit']), repairCents, netCents: collected - repairCents });
    }
    const tot = (k: string) => properties.reduce((n, p) => n + p[k], 0);
    return { month, properties, totals: { chargedCents: tot('chargedCents'), collectedCents: tot('collectedCents'), creditsCents: tot('creditsCents'), repairCents: tot('repairCents'), netCents: tot('netCents') },
      note: 'Every property on one page, as recorded. The Personal CFO hub reads this same statement for owners — rent income beside the rest of their money, never held by BuildToKey.' };
  });

  // The proposals engine, shared by the desk read and the chat shell: everything waiting,
  // read off the live leases, ledger, deadlines, vacancies and requests of this company.
  const proposalsFor = (db: any, tenantId: string | string[], asOf: string) => {
    const ids = Array.isArray(tenantId) ? tenantId : [tenantId];
    const proposals: any[] = [];
    for (const l of all(db, `SELECT l.* FROM leases l JOIN rental_properties p ON p.id = l.property_id WHERE ${managedPred(ids)} AND l.status = 'active'`, ...managedArgs(ids))) {
      const d = JSON.parse(l.json), b = balanceOf(db, l.id);
      if (b.balanceCents > 0) proposals.push({ kind: 'rent_reminder', leaseId: l.id, unit: d.unitLabel, balanceCents: b.balanceCents,
        draft: `Hi ${d.residents[0]?.name ?? ''}, a friendly reminder: your balance for ${d.unitLabel} is $${(b.balanceCents / 100).toLocaleString('en-US')}. If you have already paid, thank you — please reply and we will check.`, sends: 'a person sends it' });
    }
    for (const x of deadlines(db, ids, asOf)) proposals.push({ kind: x.kind, leaseId: x.leaseId, unit: x.unit, dueOn: x.dueOn, overdue: x.overdue, what: x.what, rule: x.rule,
      ...(x.kind === 'lease_ending' ? { note: 'Renewal rent is the owner’s decision — no number is proposed.' } : {}) });
    for (const u of all(db, `SELECT u.*, p.json AS pj FROM rental_units u JOIN rental_properties p ON p.id = u.property_id WHERE ${managedPred(ids)} AND u.status = 'vacant'`, ...managedArgs(ids))) {
      const days = daysBetween(u.status_since, asOf);
      const listed = !!one(db, "SELECT 1 FROM rental_listings WHERE unit_id = ? AND status = 'open'", u.id);
      if (days >= 7 || !listed) proposals.push({ kind: 'vacancy', unitId: u.id, unit: u.label, property: JSON.parse(u.pj).name, vacantDays: days, listed, what: listed ? `Vacant ${days} days and listed — review the listing` : 'Vacant and not listed — post a listing' });
    }
    for (const r of all(db, `SELECT r.* FROM rental_requests r JOIN rental_properties p ON p.id = r.property_id WHERE ${managedPred(ids)} AND r.status IN ('new','assigned')`, ...managedArgs(ids))) {
      const d = JSON.parse(r.json), age = daysBetween(r.created_at.slice(0, 10), asOf);
      if (d.triage.urgency === 'emergency' || age >= 3) proposals.push({ kind: d.triage.urgency === 'emergency' ? 'maintenance_emergency' : 'maintenance_waiting', requestId: r.id, category: d.category, ageDays: age, warrantyCovered: !!d.warranty?.covered,
        what: d.warranty?.covered ? 'Covered by the builder’s warranty — send it to the warranty desk' : d.triage.urgency === 'emergency' ? 'Possible emergency — call it in now' : `Waiting ${age} days` });
    }
    return proposals;
  };

  app.get('/rentals/agent', 'any', (c) => {
    if (!canManage(c.db, c.auth)) throw forbidden();
    const asOf = c.url.searchParams.get('asOf') ?? today();
    return { asOf, proposals: proposalsFor(c.db, managerTenantIds(c.db, c.auth), asOf), agent: { name: 'Rentals agent', decides: 'never — it drafts and flags; a person sends, approves, assigns and sets every price.' } };
  });

  // ---------- The rentals chat shell (signed-in desk) ----------
  // Same propose -> confirm discipline as module 21: "what's waiting?" answers from the live
  // proposals engine above; a drafted reply is stored as a PENDING proposal and nothing is
  // sent — the send happens only on POST /rentals/agent/proposals/:id/confirm, by the person.
  app.post('/rentals/agent/command', 'any', async (c) => {
    if (!canManage(c.db, c.auth)) throw forbidden();
    requireFields(c.body, ['text']);
    const text = String(c.body.text).slice(0, 4000);
    const t = text.toLowerCase();
    const asOf = isDate(c.body?.asOf) ? c.body.asOf : today();
    if (/\bdraft\b/.test(t)) {
      // A reply draft needs its lead (the recipient + the listing it asked about).
      const leadId = String(c.body.leadId ?? text.match(/\blead\s+([A-Za-z0-9_-]+)/)?.[1] ?? '');
      if (!leadId) throw bad('Name the lead to draft a reply for — e.g. "draft a reply to lead <id>: is it still available?"');
      const lr = need(one(c.db, 'SELECT * FROM rental_leads WHERE id = ?', leadId), 'Lead');
      const ld = JSON.parse(lr.json);
      const lst = listingOf(c.db, lr.listing_id);
      need_(c.db, c.auth, lst.property_id, ['manager']);
      const question = String(c.body.question ?? text.split(':').slice(1).join(':').trim() ?? '').slice(0, 2000) || 'Is it still available?';
      const d = replyDraft(lst.d, unitOf(c.db, lst.unit_id), question);
      const id = newId('prop');
      run(c.db, 'INSERT INTO agent_proposals (id, tenant_id, account_id, project_id, json, status, created_at) VALUES (?,?,?,?,?,?,?)',
        id, c.auth.tenantId, c.auth.accountId, lr.id, JSON.stringify({ kind: 'rentals_reply', leadId: lr.id, listingId: lst.id, question, draft: d.draft, guarded: d.guarded }), 'pending', now());
      run(c.db, 'INSERT INTO agent_messages (tenant_id, account_id, project_id, role, content, at) VALUES (?,?,?,?,?,?)', c.auth.tenantId, c.auth.accountId, lr.id, 'assistant', `Drafted a reply to ${ld.name ?? 'the lead'} — waiting for your confirm to send.`, now());
      return { reply: `Draft ready for ${ld.name ?? 'the lead'} — review it, then confirm to send. Nothing has been sent.`, proposalId: id, draft: d.draft, guarded: d.guarded, needsConfirmation: true, sent: false, proposals: [] };
    }
    const proposals = proposalsFor(c.db, managerTenantIds(c.db, c.auth), asOf);
    const reply = proposals.length
      ? `${proposals.length} thing(s) waiting: ${proposals.slice(0, 6).map((p: any) => p.what ?? (p.kind === 'rent_reminder' ? `Unit ${p.unit} — balance $${((p.balanceCents ?? 0) / 100).toLocaleString('en-US')}` : p.kind.replace(/_/g, ' '))).join('; ')}.`
      : 'Nothing is waiting — every lease, deadline and request is clear right now.';
    run(c.db, 'INSERT INTO agent_messages (tenant_id, account_id, project_id, role, content, at) VALUES (?,?,?,?,?,?)', c.auth.tenantId, c.auth.accountId, null, 'assistant', reply, now());
    return { reply, proposals, sent: false };
  });

  // Only the person turns a drafted reply into a sent one (the module-21 R3 rule, rentals side).
  app.post('/rentals/agent/proposals/:id/confirm', 'any', async (c) => {
    if (!canManage(c.db, c.auth)) throw forbidden();
    const pr = need(one(c.db, 'SELECT * FROM agent_proposals WHERE id = ?', c.params[0]), 'Proposal');
    if (pr.tenant_id !== c.auth.tenantId) throw forbidden();
    if (pr.status !== 'pending') throw new HttpError(409, `Proposal is ${pr.status}`);
    const d = JSON.parse(pr.json);
    if (d.kind !== 'rentals_reply') throw bad('That proposal is not a rentals reply draft');
    const lr = need(one(c.db, 'SELECT * FROM rental_leads WHERE id = ?', d.leadId), 'Lead');
    const ld = JSON.parse(lr.json);
    const lst = listingOf(c.db, lr.listing_id);
    need_(c.db, c.auth, lst.property_id, ['manager']);
    let delivery: any = null;
    if (ld.email) delivery = await sendEmail(c.db, ld.email, `About ${lst.d.title ?? 'your inquiry'}`, d.draft);
    const entry = { from: 'manager', text: d.draft, at: now(), by: c.auth.accountId, delivery, via: 'rentals-agent' };
    ld.messages = [...(ld.messages ?? []), entry];
    run(c.db, 'UPDATE rental_leads SET json = ?, status = ? WHERE id = ?', JSON.stringify(ld), lr.status === 'new' ? 'contacted' : lr.status, lr.id);
    run(c.db, "UPDATE agent_proposals SET status = 'confirmed' WHERE id = ?", pr.id);
    return { confirmed: true, sent: true, delivery, leadId: lr.id, note: delivery ? (delivery.delivered ? 'Sent.' : 'Recorded on the lead thread; the mail is queued — no mail transport is configured, so it has not left yet.') : 'Recorded on the lead thread — this lead has no email address, so nothing left the platform.' };
  });
}

export const rentalsPublic = () => process.env.CP_SITE_MODE === 'public' || String(process.env.CP_RENTALS_PREVIEW ?? '').trim() === '1';

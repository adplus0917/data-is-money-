// The split-payment engine. "Everybody who plugs in pays the platform — at the click,
// never chased afterward." A payment through the platform is one charge that a payment
// processor splits: the vendor's share goes to the vendor's connected account and the
// platform's royalty is taken in the same transaction (marketplace / "application fee"
// style, e.g. Stripe Connect or Adyen for Platforms).
//
// No processor is hard-wired. A PaymentProvider is plugged in at startup (Miguel picks the
// processor). With none connected, paid bookings are refused rather than recorded as
// "pay later" — the royalty is never something to collect afterward.
//
// The royalty rate is NOT in code: the platform admin records each vendor's signed
// contract (basis points + contract reference). No contract on file → no booking.

import { all, one, run, type DB } from './db.ts';
import { HttpError, newId, now } from './http.ts';

export interface ChargeRequest {
  amountCents: number;
  platformFeeCents: number;
  payeeTenantId: string;
  payeeAccountRef: string;   // the vendor's connected-account id at the processor
  description: string;
  idempotencyKey: string;
}
export interface PaymentProvider {
  name: string;
  charge(r: ChargeRequest): Promise<{ reference: string; status: 'succeeded' | 'pending' | 'failed' }>;
}

let provider: PaymentProvider | null = null;
export const setPaymentProvider = (p: PaymentProvider | null) => { provider = p; };
export const paymentProvider = () => provider;

export function vendorContract(db: DB, vendorTenantId: string) {
  const r = one(db, 'SELECT json FROM vendor_profiles WHERE tenant_id = ?', vendorTenantId);
  const c = r ? JSON.parse(r.json).contract ?? null : null;
  return c && Number.isInteger(c.royaltyBps) ? c as { royaltyBps: number; rebateBps: number | null; contractRef: string; payoutAccountRef: string | null; signedAt: string } : null;
}

/** Split one payment at the click. Returns the recorded split. */
export async function chargeWithSplit(db: DB, o: { vendorTenantId: string; amountCents: number; refKind: string; refId: string; description: string; payerTenantId: string }) {
  if (!Number.isSafeInteger(o.amountCents) || o.amountCents <= 0) throw new HttpError(400, 'Amount must be a positive whole number of cents');
  const contract = vendorContract(db, o.vendorTenantId);
  if (!contract) throw new HttpError(409, 'This vendor has no signed platform contract on file — they cannot take paid bookings yet');
  if (!contract.payoutAccountRef) throw new HttpError(409, 'This vendor has not connected a payout account yet');
  if (!provider) throw new HttpError(503, 'Payments are not connected yet — no booking is charged until the processor is live');
  const platformFeeCents = Math.round((o.amountCents * contract.royaltyBps) / 10_000);
  const id = newId('pay');
  const res = await provider.charge({ amountCents: o.amountCents, platformFeeCents, payeeTenantId: o.vendorTenantId, payeeAccountRef: contract.payoutAccountRef, description: o.description.slice(0, 200), idempotencyKey: `${o.refKind}:${o.refId}` });
  if (res.status === 'failed') throw new HttpError(402, 'The payment did not go through');
  run(db, 'INSERT INTO payment_splits (id, ref_kind, ref_id, payer_tenant_id, vendor_tenant_id, amount_cents, platform_fee_cents, vendor_cents, royalty_bps, contract_ref, provider, provider_ref, status, at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    id, o.refKind, o.refId, o.payerTenantId, o.vendorTenantId, o.amountCents, platformFeeCents, o.amountCents - platformFeeCents, contract.royaltyBps, contract.contractRef, provider.name, res.reference, res.status, now());
  return { paymentId: id, amountCents: o.amountCents, platformFeeCents, vendorCents: o.amountCents - platformFeeCents, status: res.status, providerReference: res.reference };
}

/** Manufacturer rebates accrue on product purchases (back-end retail rebate, per contract). */
export function accrueRebate(db: DB, o: { manufacturerTenantId: string; productId: string; purchaseCents: number; refKind: string; refId: string }) {
  const contract = vendorContract(db, o.manufacturerTenantId);
  if (!contract?.rebateBps) return null;
  const cents = Math.round((o.purchaseCents * contract.rebateBps) / 10_000);
  run(db, 'INSERT INTO rebate_accruals (manufacturer_tenant_id, product_id, ref_kind, ref_id, purchase_cents, rebate_cents, rebate_bps, contract_ref, at) VALUES (?,?,?,?,?,?,?,?,?)',
    o.manufacturerTenantId, o.productId, o.refKind, o.refId, o.purchaseCents, cents, contract.rebateBps, contract.contractRef, now());
  return { rebateCents: cents };
}

export function platformRevenue(db: DB) {
  const fees = all(db, "SELECT ref_kind, COUNT(*) AS n, SUM(amount_cents) AS gross, SUM(platform_fee_cents) AS fees FROM payment_splits WHERE status <> 'failed' GROUP BY ref_kind");
  const rebates = all(db, 'SELECT manufacturer_tenant_id, SUM(rebate_cents) AS cents, COUNT(*) AS n FROM rebate_accruals GROUP BY manufacturer_tenant_id');
  return { royaltiesByKind: fees.map((r) => ({ kind: r.ref_kind, payments: Number(r.n), grossCents: Number(r.gross), platformFeeCents: Number(r.fees) })), rebatesAccrued: rebates.map((r) => ({ manufacturerTenantId: r.manufacturer_tenant_id, purchases: Number(r.n), rebateCents: Number(r.cents) })) };
}

/** A sale where the platform itself is the seller (e.g. a resale report): the whole amount is the platform's. */
export async function chargePlatform(db: DB, o: { amountCents: number; refKind: string; refId: string; description: string; payerRef: string }) {
  if (!Number.isSafeInteger(o.amountCents) || o.amountCents <= 0) throw new HttpError(503, 'No price is set for this yet');
  if (!provider) throw new HttpError(503, 'Payments are not connected yet — nothing is charged until the processor is live');
  const id = newId('pay');
  const res = await provider.charge({ amountCents: o.amountCents, platformFeeCents: o.amountCents, payeeTenantId: 'platform', payeeAccountRef: 'platform', description: o.description.slice(0, 200), idempotencyKey: `${o.refKind}:${o.refId}` });
  if (res.status === 'failed') throw new HttpError(402, 'The payment did not go through');
  run(db, 'INSERT INTO payment_splits (id, ref_kind, ref_id, payer_tenant_id, vendor_tenant_id, amount_cents, platform_fee_cents, vendor_cents, royalty_bps, contract_ref, provider, provider_ref, status, at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    id, o.refKind, o.refId, o.payerRef.slice(0, 120), 'platform', o.amountCents, o.amountCents, 0, 10_000, 'platform sale', provider.name, res.reference, res.status, now());
  return { paymentId: id, amountCents: o.amountCents, status: res.status, providerReference: res.reference };
}

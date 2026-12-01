// 35 — Claim your home: an EXISTING house gets its free Home Record + maintenance calendar.
// Existing homes far outnumber new builds, so this is the biggest door into the platform.
//
// Rules:
//  * The parcel must be found in the county's own parcel source (module 01 registry) — the
//    platform never invents an address. No source / not found = a lead, followed up by a person.
//  * Ownership is reviewed by a person (proof: deed, tax bill, closing disclosure, utility bill).
//    No automatic "you own this" — that is how these products get abused.
//  * A parcel that already has an owner on record is never handed to a second claimant;
//    it goes to dispute review. A new-build record with no owner yet can be attached on review.
//  * The proof document is kept for the review only; the Home Record stores the kind of proof,
//    never the document, and the resale report never shows who the owner is.

import { all, one, run, tx } from '../core/db.ts';
import { App, HttpError, RawResponse, bad, forbidden, need, newId, now, requireFields } from '../core/http.ts';
import { appendHomeEvent, assertTenantHasBlob, readBlob } from '../core/repo.ts';
import { lookup } from './01-land.ts';
import { queueMessage } from './31-field.ts';

const PROOF_KINDS = ['deed', 'tax_bill', 'closing_disclosure', 'utility_bill'] as const;
const pub = (r: any) => ({ id: r.id, status: r.status, parcelKey: r.parcel_key, ...JSON.parse(r.json), createdAt: r.created_at });

export function mount(app: App) {
  app.post('/claims', ['homeowner'], async (c) => {
    requireFields(c.body, ['state', 'county', 'proofSha256', 'proofKind']);
    if (!(PROOF_KINDS as readonly string[]).includes(c.body.proofKind)) throw bad(`proofKind must be ${PROOF_KINDS.join(', ')}`);
    if (!c.body.parcelId && !c.body.address) throw bad('Give the address or the parcel number');
    assertTenantHasBlob(c.db, c.auth.tenantId, c.body.proofSha256);
    let intel: any = null, why = '';
    try { intel = await lookup(c.db, { state: c.body.state, county: c.body.county, parcelId: c.body.parcelId, address: c.body.address }); }
    catch (e: any) { why = e.message; }
    if (!intel) {
      // Not a rejection: a person matches it to county records and follows up.
      const id = newId('lead');
      run(c.db, 'INSERT INTO claim_leads (id, account_id, json, created_at) VALUES (?,?,?,?)', id, c.auth.accountId,
        JSON.stringify({ state: String(c.body.state).slice(0, 2), county: String(c.body.county).slice(0, 60), address: String(c.body.address ?? '').slice(0, 200), parcelId: c.body.parcelId ?? null, proofSha256: c.body.proofSha256, proofKind: c.body.proofKind, reason: why.slice(0, 300) }), now());
      return { status: 'address_queued', leadId: id, message: 'We could not match this to the county parcel records automatically. A person will match it and follow up — nothing was guessed.' };
    }
    const parcelKey = `${intel.state}-${intel.county}-${intel.parcelId}`.toLowerCase().replace(/[^a-z0-9-]/g, '');
    if (one(c.db, "SELECT 1 FROM claims WHERE parcel_key = ? AND account_id = ? AND status = 'pending'", parcelKey, c.auth.accountId)) throw new HttpError(409, 'You already have a claim waiting on this home');
    const existing = one(c.db, 'SELECT id, owner_account_id FROM home_records WHERE parcel_id IN (?, ?)', parcelKey, intel.parcelId);
    const id = newId('claim');
    const data = { address: intel.address, parcelId: intel.parcelId, state: intel.state, county: intel.county, proofSha256: c.body.proofSha256, proofKind: c.body.proofKind,
      tenantId: c.auth.tenantId, existingRecord: existing ? { homeId: existing.id, hasOwner: !!existing.owner_account_id } : null };
    run(c.db, 'INSERT INTO claims (id, parcel_key, account_id, status, json, created_at) VALUES (?,?,?,?,?,?)', id, parcelKey, c.auth.accountId, existing?.owner_account_id ? 'disputed' : 'pending', JSON.stringify(data), now());
    return { id, status: existing?.owner_account_id ? 'disputed' : 'pending', address: intel.address,
      message: existing?.owner_account_id ? 'This home already has an owner on record. A person will review your proof.' : 'Thanks — a person reviews your proof, usually within two business days.' };
  });
  app.get('/claims', ['homeowner'], (c) => all(c.db, 'SELECT * FROM claims WHERE account_id = ? ORDER BY created_at DESC', c.auth.accountId).map((r) => { const p = pub(r); delete p.proofSha256; delete p.tenantId; return p; }));

  // ---------- review (platform staff) ----------
  app.get('/admin/claims', 'admin', (c) => {
    const st = c.url.searchParams.get('status') ?? 'pending';
    return { claims: all(c.db, 'SELECT * FROM claims WHERE status = ? ORDER BY created_at', st).map(pub), leads: st === 'pending' ? all(c.db, 'SELECT id, json, created_at FROM claim_leads WHERE resolved_at IS NULL ORDER BY created_at').map((r) => ({ id: r.id, ...JSON.parse(r.json), createdAt: r.created_at })) : [] };
  });
  app.get('/admin/claims/:id/proof', 'admin', (c) => {
    const r = need(one(c.db, 'SELECT json FROM claims WHERE id = ?', c.params[0]), 'Claim');
    const d = JSON.parse(r.json);
    const ct = one(c.db, 'SELECT content_type FROM storage_objects WHERE sha256 = ? AND tenant_id = ?', d.proofSha256, d.tenantId)?.content_type ?? 'application/octet-stream';
    return new RawResponse(ct, readBlob(c.blobDir, d.proofSha256));
  });
  app.post('/admin/claims/:id/decide', 'admin', (c) => {
    requireFields(c.body, ['decision']);
    const r = need(one(c.db, 'SELECT * FROM claims WHERE id = ?', c.params[0]), 'Claim');
    if (!['pending', 'disputed'].includes(r.status)) throw new HttpError(409, `Claim is ${r.status}`);
    const d = JSON.parse(r.json);
    const note = String(c.body.note ?? '').slice(0, 500);
    const email = one(c.db, 'SELECT email FROM accounts WHERE id = ?', r.account_id)?.email;
    if (c.body.decision === 'rejected') {
      run(c.db, "UPDATE claims SET status = 'rejected', json = ? WHERE id = ?", JSON.stringify({ ...d, decision: { at: now(), note } }), r.id);
      if (email) queueMessage(c.db, d.tenantId, null, 'claim_rejected', email, 'About your home claim', `We could not confirm ownership of ${d.address}. ${note}`, `claim:${r.id}:rejected`);
      return { id: r.id, status: 'rejected' };
    }
    if (c.body.decision !== 'verified') throw bad('decision must be verified or rejected');
    return tx(c.db, () => {
      const existing = one(c.db, 'SELECT id, owner_account_id FROM home_records WHERE parcel_id IN (?, ?)', r.parcel_key, d.parcelId);
      if (existing?.owner_account_id && existing.owner_account_id !== r.account_id && !c.body.ownershipChangeRef) {
        throw new HttpError(409, 'This home already has an owner on record — record the deed / transfer reference (ownershipChangeRef) to move it');
      }
      let homeId: string;
      if (existing) {
        homeId = existing.id;
        run(c.db, 'UPDATE home_records SET owner_account_id = ? WHERE id = ?', r.account_id, homeId);
        appendHomeEvent(c.db, homeId, existing.owner_account_id ? 'ownership_changed' : 'owner_claimed', { proofKind: d.proofKind, ownershipChangeRef: c.body.ownershipChangeRef ?? null }, 'platform', true);
      } else {
        homeId = newId('home');
        run(c.db, 'INSERT INTO home_records (id, tenant_id, parcel_id, project_id, owner_account_id, created_at) VALUES (?,?,?,?,?,?)', homeId, d.tenantId, r.parcel_key, null, r.account_id, now());
        appendHomeEvent(c.db, homeId, 'claim_verified', { proofKind: d.proofKind, state: d.state, county: d.county, parcelId: d.parcelId }, 'platform', true);
      }
      run(c.db, "UPDATE claims SET status = 'verified', json = ? WHERE id = ?", JSON.stringify({ ...d, decision: { at: now(), note }, homeId }), r.id);
      if (email) queueMessage(c.db, d.tenantId, null, 'claim_verified', email, 'Your home record is ready', `Your claim for ${d.address} is confirmed. Add your roof, AC, water heater and windows to start the maintenance calendar.`, `claim:${r.id}:verified`);
      return { id: r.id, status: 'verified', homeId };
    });
  });
  app.post('/admin/claim-leads/:id/resolve', 'admin', (c) => {
    need(one(c.db, 'SELECT 1 FROM claim_leads WHERE id = ?', c.params[0]), 'Lead');
    run(c.db, 'UPDATE claim_leads SET resolved_at = ?, resolution = ? WHERE id = ?', now(), String(c.body.note ?? '').slice(0, 500), c.params[0]);
    return { id: c.params[0], resolved: true };
  });
}
